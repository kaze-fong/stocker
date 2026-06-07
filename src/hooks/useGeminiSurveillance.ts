import { useEffect, useRef, useState, useCallback } from 'react';

export type ToolCallData = {
  functionCall: {
    id: string;
    name: string;
    args: Record<string, any>;
  };
};

type UseGeminiSurveillanceOptions = {
  apiKey: string;
  onToolCall?: (toolCall: ToolCallData["functionCall"]) => Promise<any>;
  systemInstruction?: string;
  tools?: any[];
};

const HOST = "generativelanguage.googleapis.com";
const MODEL = "models/gemini-3.1-flash-live-preview";
// const MODEL = "models/gemini-2.5-flash-native-audio-latest";
// reference: https://ai.google.dev/api/live

export function useGeminiSurveillance({ apiKey, onToolCall, systemInstruction, tools }: UseGeminiSurveillanceOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const websocketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const isMounted = useRef(true);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const connect = useCallback(async () => {
    if (websocketRef.current || !apiKey) return;

    try {
      const uri = `wss://${HOST}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
      const ws = new WebSocket(uri);
      websocketRef.current = ws;

      ws.onopen = () => {
        setIsConnected(true);
        console.log("Surveillance connected to Gemini 3.1 Live");

        const setupMessage = {
          setup: {
            model: MODEL,
            generationConfig: {
              responseModalities: ["AUDIO"],
            },
            systemInstruction: systemInstruction ? {
              parts: [{ text: systemInstruction }]
            } : undefined,
            tools: tools
          }
        };


        ws.send(JSON.stringify(setupMessage));
        console.log("Sent setup message (v1beta)");

        const initialMessage = {
          clientContent: {
            turns: [
              {
                role: "user",
                parts: [{ text: "Surveillance camera active. Observing for movement." }]
              }
            ],
            turnComplete: true
          }
        };
        ws.send(JSON.stringify(initialMessage));
      };

      ws.onmessage = async (event) => {
        let data;
        try {
          if (event.data instanceof Blob) {
            data = JSON.parse(await event.data.text());
          } else {
            data = JSON.parse(event.data);
          }
        } catch (e) {
          console.error("Error parsing message", e);
          return;
        }

        console.log("Server Message:", data);

        if (data.serverContent?.modelTurn?.parts) {
          for (const part of data.serverContent.modelTurn.parts) {
            if (part.text) {
              setMessages(prev => [...prev, `Gemini: ${part.text}`]);
            }
          }
        }

        const transcription = data.serverContent?.modelTurn?.parts?.find((p: any) => p.text)?.text ||
          data.serverContent?.outputTranscription?.text ||
          data.outputTranscription ||
          data.output_transcription;

        if (transcription && typeof transcription === 'string') {
          setMessages(prev => {
            const last = prev[prev.length - 1];
            if (last && last.startsWith('Gemini (Thought):')) {
              return [...prev.slice(0, -1), last + transcription];
            } else {
              return [...prev, `Gemini (Thought): ${transcription}`];
            }
          });
        }

        if (data.toolCall?.functionCalls) {
          for (const call of data.toolCall.functionCalls) {
            if (onToolCall) {
              const result = await onToolCall(call);
              const toolResponse = {
                toolResponse: {
                  functionResponses: [{
                    id: call.id,
                    name: call.name,
                    response: { result }
                  }]
                }
              };
              ws.send(JSON.stringify(toolResponse));
            }
          }
        }
      };

      ws.onerror = (err) => {
        console.error("WebSocket error", err);
        setIsConnected(false);
      };

      ws.onclose = (event) => {
        setIsConnected(false);
        console.log(`WebSocket closed with code: ${event.code}, reason: ${event.reason}`);
        websocketRef.current = null;
      };

    } catch (err) {
      console.error("Failed to connect surveillance session", err);
    }
  }, [apiKey, onToolCall, systemInstruction, tools]);

  const disconnect = useCallback(() => {
    if (websocketRef.current) {
      websocketRef.current.close();
      websocketRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      streamRef.current = null;
    }
    if (videoIntervalRef.current) {
      clearInterval(videoIntervalRef.current);
      videoIntervalRef.current = null;
    }
    setIsConnected(false);
  }, []);

  const captureMedia = useCallback(async (videoElement: HTMLVideoElement) => {
    try {
      console.log("Requesting camera access...");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });

      if (!isMounted.current) {
        console.log("Component unmounted while waiting for camera. Aborting capture.");
        stream.getTracks().forEach(t => t.stop());
        return;
      }

      console.log("Camera access granted, attaching to video element.");

      streamRef.current = stream;
      videoElement.srcObject = stream;

      videoElement.play().catch(e => console.error("Error playing video:", e));

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');

      if (videoIntervalRef.current) {
        clearInterval(videoIntervalRef.current);
      }

      console.log("Setting up video capture interval");

      videoIntervalRef.current = setInterval(() => {
        const ws = websocketRef.current;
        if (!ctx || !ws || ws.readyState !== WebSocket.OPEN) {
          console.log("Skipping frame: ws not ready", { hasCtx: !!ctx, hasWs: !!ws, state: ws?.readyState });
          return;
        }

        if (videoElement.readyState < 2 || videoElement.videoWidth === 0) {
          console.log("Skipping frame: video not ready", { readyState: videoElement.readyState, width: videoElement.videoWidth });
          return;
        }

        canvas.width = videoElement.videoWidth;
        canvas.height = videoElement.videoHeight;
        ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);

        const dataUrl = canvas.toDataURL('image/jpeg', 0.5);
        const base64Data = dataUrl.split(',')[1];

        try {
          ws.send(JSON.stringify({
            realtimeInput: {
              video: {
                mimeType: "image/jpeg",
                data: base64Data
              }
            }
          }));
          console.log("Sent frame successfully.");
        } catch (e) {
          console.error("Error sending frame:", e);
        }
      }, 1000); // Send 1 frame per second

    } catch (err) {
      console.error('Error starting media', err);
    }
  }, []);

  useEffect(() => {
    return () => disconnect();
  }, [disconnect]);

  return {
    isConnected,
    connect,
    disconnect,
    captureMedia,
    messages
  };
}
