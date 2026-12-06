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
  activePersonName?: string | null;
};

const HOST = "generativelanguage.googleapis.com";
const MODEL = "models/gemini-3.1-flash-live-preview";
// const MODEL = "models/gemini-2.5-flash-native-audio-latest";
// reference: https://ai.google.dev/api/live

export function useGeminiSurveillance({ apiKey, onToolCall, systemInstruction, tools, activePersonName }: UseGeminiSurveillanceOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const websocketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const isTurnInProgressRef = useRef(false);
  const isToolCallPendingRef = useRef(false);
  const lastTurnEndTimeRef = useRef(0);
  const thoughtTurnOpenRef = useRef(false);
  const activePersonNameRef = useRef<string | null>(activePersonName ?? null);
  const isMounted = useRef(true);

  useEffect(() => {
    activePersonNameRef.current = activePersonName ?? null;
  }, [activePersonName]);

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
        if (websocketRef.current !== ws) {
          ws.close();
          return;
        }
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

        if (data.setupComplete) {
          isTurnInProgressRef.current = true;
          ws.send(JSON.stringify({
            realtimeInput: {
              text: "Surveillance camera active. Observing for movement."
            }
          }));
        }

        if (data.serverContent?.modelTurn?.parts) {
          isTurnInProgressRef.current = true;
          for (const part of data.serverContent.modelTurn.parts) {
            if (part.text) {
              setMessages(prev => [...prev.slice(-19), `Gemini: ${part.text}`]);
            }
          }
        }

        const transcription = data.serverContent?.modelTurn?.parts?.find((p: any) => p.text)?.text ||
          data.serverContent?.outputTranscription?.text ||
          data.outputTranscription ||
          data.output_transcription;

        if (transcription && typeof transcription === 'string') {
          isTurnInProgressRef.current = true;
          setMessages(prev => {
            const last = prev[prev.length - 1];
            if (thoughtTurnOpenRef.current && last && last.startsWith('Gemini (Thought):')) {
              return [...prev.slice(0, -1), last + transcription];
            } else {
              thoughtTurnOpenRef.current = true;
              return [...prev.slice(-19), `Gemini (Thought): ${transcription}`];
            }
          });
        }

        if (data.serverContent?.turnComplete || data.serverContent?.interrupted) {
          isTurnInProgressRef.current = false;
          thoughtTurnOpenRef.current = false;
          lastTurnEndTimeRef.current = Date.now();
        }

        if (data.toolCall?.functionCalls) {
          isToolCallPendingRef.current = true;
          try {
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
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify(toolResponse));
                }
              }
            }
          } finally {
            isToolCallPendingRef.current = false;
          }
        }
      };

      ws.onerror = (err) => {
        console.error("WebSocket error", err);
        if (websocketRef.current === ws) {
          setIsConnected(false);
        }
      };

      ws.onclose = (event) => {
        console.log(`WebSocket closed with code: ${event.code}, reason: ${event.reason}`);
        if (websocketRef.current === ws) {
          websocketRef.current = null;
          setIsConnected(false);
          if (videoIntervalRef.current) {
            clearInterval(videoIntervalRef.current);
            videoIntervalRef.current = null;
          }
          isTurnInProgressRef.current = false;
          isToolCallPendingRef.current = false;
          thoughtTurnOpenRef.current = false;
          lastTurnEndTimeRef.current = 0;
        }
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
    isTurnInProgressRef.current = false;
    isToolCallPendingRef.current = false;
    thoughtTurnOpenRef.current = false;
    lastTurnEndTimeRef.current = 0;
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

      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      }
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

        if (isToolCallPendingRef.current) {
          return;
        }

        try {
          ws.send(JSON.stringify({
            realtimeInput: {
              video: {
                mimeType: "image/jpeg",
                data: base64Data
              }
            }
          }));
          // Without audio/VAD, Gemini Live buffers video until a turn is triggered.
          // Only trigger a new check after the previous turn has completed + cooled down.
          if (
            !isTurnInProgressRef.current &&
            lastTurnEndTimeRef.current > 0 &&
            Date.now() - lastTurnEndTimeRef.current >= 4000
          ) {
            isTurnInProgressRef.current = true;
            const personPrefix = activePersonNameRef.current
              ? `Active person in frame: ${activePersonNameRef.current}. `
              : "";
            ws.send(JSON.stringify({
              realtimeInput: {
                text: `${personPrefix}Check the recent video frames. If an item was moved from one location to another, call move_item immediately.`
              }
            }));
          }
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
