import { useEffect, useRef, useState, useCallback } from 'react';

export type ToolCallData = {
  functionCall: {
    id: string;
    name: string;
    args: Record<string, any>;
  };
};

type UseGeminiLiveOptions = {
  apiKey: string;
  onToolCall?: (toolCall: ToolCallData["functionCall"], context: { addMessage: (text: string, role?: string) => void }) => Promise<any>;
  systemInstruction?: string;
  tools?: any[];
  isPassiveMode?: boolean;
};

const HOST = "generativelanguage.googleapis.com";
const MODEL = "models/gemini-2.5-flash-native-audio-latest";

export function useGeminiLive({ apiKey, onToolCall, systemInstruction, tools, isPassiveMode }: UseGeminiLiveOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const [messages, setMessages] = useState<string[]>([]);
  const [userTranscript, setUserTranscript] = useState<string>("");
  const [isMicMuted, setIsMicMuted] = useState<boolean>(false);
  const isMicMutedRef = useRef<boolean>(false);

  const websocketRef = useRef<WebSocket | null>(null);

  const audioContextRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const videoIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const nextStartTime = useRef<number>(0);

  const playAudioChunk = useCallback((base64Pcm: string) => {
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({
          sampleRate: 24000,
        });
      }
      const ctx = audioContextRef.current;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(err => console.error("Could not resume audio context", err));
      }

      // Convert base64 to Float32Array
      const binaryString = window.atob(base64Pcm);
      const len = binaryString.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      const int16 = new Int16Array(bytes.buffer);
      const float32 = new Float32Array(int16.length);
      for (let i = 0; i < int16.length; i++) {
        float32[i] = int16[i] / 32768.0;
      }

      const buffer = ctx.createBuffer(1, float32.length, 24000);
      buffer.getChannelData(0).set(float32);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      if (nextStartTime.current < now) {
        nextStartTime.current = now;
      }
      source.start(nextStartTime.current);
      nextStartTime.current += buffer.duration;

    } catch (e) {
      console.error("Audio playback error", e);
    }
  }, []);

  const connect = useCallback(async () => {
    if (websocketRef.current || !apiKey) return;

    try {
      const uri = `wss://${HOST}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
      const ws = new WebSocket(uri);
      websocketRef.current = ws;

      ws.onopen = () => {
        setIsConnected(true);
        console.log("Connected to Gemini Live");

        const setupMessage = {
          setup: {
            model: isPassiveMode ? "models/gemini-3.1-flash-live-preview" : MODEL,
            generation_config: isPassiveMode
              ? { response_modalities: ["TEXT"] }
              : {
                response_modalities: ["AUDIO"],
                speech_config: {
                  voice_config: { prebuilt_voice_config: { voice_name: "Aoede" } }
                }
              },
            system_instruction: systemInstruction ? {
              parts: [{ text: systemInstruction }]
            } : undefined,
            tools: tools,
          }
        };

        ws.send(JSON.stringify(setupMessage));
        console.log("Sent setup message");

        const initialMessage = {
          clientContent: {
            turns: [
              {
                role: "user",
                parts: [{ text: "Hello! I am ready." }]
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

        console.log("Server Message:", JSON.stringify(data, null, 2));

        if (data.serverContent?.modelTurn?.parts) {
          for (const part of data.serverContent.modelTurn.parts) {
            if (part.text) {
              setMessages(prev => {
                const last = prev[prev.length - 1];
                if (last && last.startsWith('Gemini:')) {
                  return [...prev.slice(0, -1), last + part.text];
                } else {
                  return [...prev, `Gemini: ${part.text}`];
                }
              });
            }
            if (part.inlineData && part.inlineData.mimeType.startsWith("audio/")) {
              playAudioChunk(part.inlineData.data);
            }
          }
        }

        if (data.toolCall?.functionCalls) {
          for (const call of data.toolCall.functionCalls) {
            if (onToolCall) {
              const result = await onToolCall(call, {
                addMessage: (text, role = 'System') => {
                  setMessages(prev => [...prev, `${role}: ${text}`]);
                }
              });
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

        if (data.outputTranscription || data.output_transcription) {
          const text = data.outputTranscription || data.output_transcription;
          setMessages(prev => {
            const last = prev[prev.length - 1];
            if (last && last.startsWith('Gemini:')) {
              return [...prev.slice(0, -1), last + text];
            } else {
              return [...prev, `Gemini: ${text}`];
            }
          });
        }

        if (data.serverContent?.inputTranscription?.text) {
          const text = data.serverContent.inputTranscription.text;
          setUserTranscript(prev => prev + text);
          setMessages(prev => {
            const last = prev[prev.length - 1];
            if (last && last.startsWith('User:')) {
              return [...prev.slice(0, -1), last + text];
            } else {
              return [...prev, `User: ${text}`];
            }
          });
        }
      };

      ws.onerror = (err) => {
        console.error("WebSocket error", err);
        setIsConnected(false);
      };

      ws.onclose = (event) => {
        setIsConnected(false);
        console.log(`WebSocket closed with code: ${event.code}, reason: ${event.reason}`);
      };

    } catch (err) {
      console.error("Failed to connect live session", err);
    }
  }, [apiKey, onToolCall, systemInstruction, tools, playAudioChunk]);

  const disconnect = useCallback(() => {
    if (websocketRef.current) {
      websocketRef.current.close();
      websocketRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      streamRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }
    if (videoIntervalRef.current) {
      clearInterval(videoIntervalRef.current);
      videoIntervalRef.current = null;
    }
    setIsConnected(false);
  }, []);

  const audioChunkCountRef = useRef<number>(0);

  const sendAudioData = useCallback((base64Data: string) => {
    if (websocketRef.current && websocketRef.current.readyState === WebSocket.OPEN && !isMicMutedRef.current) {
      audioChunkCountRef.current += 1;
      if (audioChunkCountRef.current % 50 === 0) {
        console.log("Sending audio chunk...", base64Data.substring(0, 20) + "...");
      }
      websocketRef.current.send(JSON.stringify({
        realtimeInput: {
          mediaChunks: [{
            mimeType: "audio/pcm;rate=16000",
            data: base64Data
          }]
        }
      }));
    }
  }, []);

  const captureMedia = useCallback(async (videoElement: HTMLVideoElement) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });

      if (!websocketRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
      }

      streamRef.current = stream;
      videoElement.srcObject = stream;

      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(4096, 1, 1);

      source.connect(processor);
      processor.connect(audioCtx.destination);

      processor.onaudioprocess = (e) => {
        const float32Data = e.inputBuffer.getChannelData(0);

        let l = float32Data.length;
        const buf = new Int16Array(l);
        while (l--) {
          buf[l] = Math.max(-1, Math.min(1, float32Data[l])) * 0x7FFF;
        }

        let binary = '';
        const bytes = new Uint8Array(buf.buffer);
        const bytesLen = bytes.byteLength;
        for (let i = 0; i < bytesLen; i++) {
          binary += String.fromCharCode(bytes[i]);
        }
        const base64Audio = window.btoa(binary);

        sendAudioData(base64Audio);
      };

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      videoIntervalRef.current = setInterval(() => {
        if (!ctx || !websocketRef.current || websocketRef.current.readyState !== WebSocket.OPEN) return;
        canvas.width = videoElement.videoWidth;
        canvas.height = videoElement.videoHeight;
        if (canvas.width === 0) return;

        ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.5);
        const base64Data = dataUrl.split(',')[1];

        websocketRef.current.send(JSON.stringify({
          realtimeInput: {
            mediaChunks: [{
              mimeType: "image/jpeg",
              data: base64Data
            }]
          }
        }));
      }, 1000);

    } catch (err) {
      console.error('Error starting media', err);
    }
  }, [sendAudioData]);

  const sendClientText = useCallback((text: string) => {
    if (websocketRef.current && isConnected) {
      websocketRef.current.send(JSON.stringify({
        clientContent: {
          turns: [{
            role: "user",
            parts: [{ text }]
          }],
          turnComplete: true
        }
      }));
      setMessages(prev => [...prev, `User: ${text}`]);
    }
  }, [isConnected]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      disconnect();
    };
  }, [disconnect]);

  const addMessage = useCallback((text: string, role: string = 'System') => {
    setMessages(prev => [...prev, `${role}: ${text}`]);
  }, []);

  const toggleMic = useCallback(() => {
    isMicMutedRef.current = !isMicMutedRef.current;
    setIsMicMuted(isMicMutedRef.current);
  }, []);

  return {
    isConnected,
    connect,
    disconnect,
    captureMedia,
    messages,
    userTranscript,
    sendClientText,
    addMessage,
    isMicMuted,
    toggleMic
  };
}

