import { useEffect, useRef, useState, useCallback } from 'react';

export type UserTranscriptEntry = {
  id: string;
  text: string;
  timestamp: string;
};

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
  onStatusChange?: (message: string, kind?: "info" | "warning") => void;
  systemInstruction?: string;
  tools?: any[];
  activePersonName?: string | null;
};

const HOST = "generativelanguage.googleapis.com";
const PRIMARY_MODEL = "models/gemini-4-live";
const FALLBACK_MODEL = "models/gemini-3.1-flash-live-preview";
// reference: https://ai.google.dev/api/live

export function useGeminiSurveillance({ apiKey, onToolCall, onStatusChange, systemInstruction, tools, activePersonName }: UseGeminiSurveillanceOptions) {
  const [isConnected, setIsConnected] = useState(false);
  const [activeModel, setActiveModel] = useState<string>(PRIMARY_MODEL);
  const [isMicEnabled, setIsMicEnabled] = useState(true);
  const [messages, setMessages] = useState<string[]>([]);
  const [userTranscripts, setUserTranscripts] = useState<UserTranscriptEntry[]>([]);
  const websocketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const videoIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectTimerRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const isTurnInProgressRef = useRef(false);
  const isToolCallPendingRef = useRef(false);
  const lastTurnEndTimeRef = useRef(0);
  const lastSpeechTimeRef = useRef(0);
  const isMicEnabledRef = useRef(true);
  const thoughtTurnOpenRef = useRef(false);
  const userUtteranceOpenRef = useRef(false);
  const setupCompleteRef = useRef(false);
  const hasTriedFallbackRef = useRef(false);
  const intentionalCloseRef = useRef(false);
  const activePersonNameRef = useRef<string | null>(activePersonName ?? null);
  const onStatusChangeRef = useRef(onStatusChange);
  const isMounted = useRef(true);

  useEffect(() => {
    isMicEnabledRef.current = isMicEnabled;
  }, [isMicEnabled]);

  const toggleMic = useCallback(() => {
    setIsMicEnabled((prev) => !prev);
  }, []);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    activePersonNameRef.current = activePersonName ?? null;
  }, [activePersonName]);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const connectWithModel = useCallback(async (modelName: string) => {
    if (websocketRef.current || !apiKey) return;

    try {
      setupCompleteRef.current = false;
      intentionalCloseRef.current = false;
      const uri = `wss://${HOST}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${apiKey}`;
      const ws = new WebSocket(uri);
      websocketRef.current = ws;

      ws.onopen = () => {
        if (websocketRef.current !== ws) {
          ws.close();
          return;
        }
        setIsConnected(true);
        setActiveModel(modelName);
        console.log(`Surveillance connected to ${modelName}`);

        const setupMessage = {
          setup: {
            model: modelName,
            generationConfig: {
              responseModalities: ["AUDIO"],
            },
            inputAudioTranscription: {},
            systemInstruction: systemInstruction ? {
              parts: [{ text: systemInstruction }]
            } : undefined,
            tools: tools
          }
        };


        ws.send(JSON.stringify(setupMessage));
        console.log(`Sent setup message (v1beta, ${modelName})`);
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
          setupCompleteRef.current = true;
          reconnectAttemptsRef.current = 0;
          isTurnInProgressRef.current = true;
          ws.send(JSON.stringify({
            realtimeInput: {
              text: "Surveillance camera active. Observing for movement."
            }
          }));
        }

        const inputTranscriptChunk =
          data.serverContent?.inputTranscription?.text ||
          data.inputTranscription?.text;

        if (inputTranscriptChunk && typeof inputTranscriptChunk === 'string') {
          const chunk = inputTranscriptChunk;
          setUserTranscripts((prev) => {
            const nowStr = new Date().toLocaleTimeString();
            if (userUtteranceOpenRef.current && prev.length > 0) {
              const last = prev[prev.length - 1];
              return [
                ...prev.slice(0, -1),
                { ...last, text: last.text + chunk },
              ];
            }
            userUtteranceOpenRef.current = true;
            return [
              ...prev.slice(-9),
              { id: `u-${Date.now()}`, text: chunk.trimStart(), timestamp: nowStr },
            ];
          });
        }

        if (data.serverContent?.modelTurn?.parts) {
          userUtteranceOpenRef.current = false;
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
          userUtteranceOpenRef.current = false;
          lastTurnEndTimeRef.current = Date.now();
        }

        if (data.toolCall?.functionCalls) {
          userUtteranceOpenRef.current = false;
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
        console.log(`WebSocket closed (${modelName}) with code: ${event.code}, reason: ${event.reason}`);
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

          if (!intentionalCloseRef.current && isMounted.current && event.code !== 1000) {
            const reasonLower = (event.reason || "").toLowerCase();
            const isHighDemandOrUnavailable =
              event.code === 1011 ||
              reasonLower.includes("high demand") ||
              reasonLower.includes("overloaded") ||
              reasonLower.includes("unavailable") ||
              !setupCompleteRef.current;

            if (
              modelName === PRIMARY_MODEL &&
              !hasTriedFallbackRef.current &&
              isHighDemandOrUnavailable
            ) {
              hasTriedFallbackRef.current = true;
              console.warn(
                `${PRIMARY_MODEL} closed (${event.code}: ${event.reason || "unknown"}). Falling back to ${FALLBACK_MODEL}.`
              );
              onStatusChangeRef.current?.(
                `gemini-4-live is busy (${event.code}). Switching to gemini-3.1-flash-live-preview...`,
                "warning"
              );
              reconnectTimerRef.current = setTimeout(() => {
                if (isMounted.current && !intentionalCloseRef.current) {
                  connectWithModel(FALLBACK_MODEL);
                }
              }, 800);
            } else if (reconnectAttemptsRef.current < 5) {
              reconnectAttemptsRef.current += 1;
              const delayMs = Math.min(8000, 1500 * reconnectAttemptsRef.current);
              console.warn(
                `Reconnecting ${modelName} in ${delayMs}ms (attempt ${reconnectAttemptsRef.current}/5)...`
              );
              onStatusChangeRef.current?.(
                `Connection interrupted (${event.code}). Reconnecting (${reconnectAttemptsRef.current}/5)...`,
                "warning"
              );
              reconnectTimerRef.current = setTimeout(() => {
                if (isMounted.current && !intentionalCloseRef.current) {
                  connectWithModel(modelName);
                }
              }, delayMs);
            }
          }
        }
      };

    } catch (err) {
      console.error("Failed to connect surveillance session", err);
    }
  }, [apiKey, onToolCall, systemInstruction, tools]);

  const connect = useCallback(async () => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    hasTriedFallbackRef.current = false;
    reconnectAttemptsRef.current = 0;
    await connectWithModel(PRIMARY_MODEL);
  }, [connectWithModel]);

  const disconnect = useCallback(() => {
    intentionalCloseRef.current = true;
    setupCompleteRef.current = false;
    hasTriedFallbackRef.current = false;
    reconnectAttemptsRef.current = 0;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (websocketRef.current) {
      websocketRef.current.close();
      websocketRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t: MediaStreamTrack) => t.stop());
      streamRef.current = null;
    }
    if (audioProcessorRef.current) {
      audioProcessorRef.current.disconnect();
      audioProcessorRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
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
      const existingLiveTrack = streamRef.current
        ?.getVideoTracks()
        .find((t) => t.readyState === "live");

      let stream = streamRef.current;
      if (!stream || !existingLiveTrack) {
        console.log("Requesting camera + microphone access...");
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
            video: true,
          });
        } catch (micErr) {
          console.warn("Microphone unavailable, falling back to video-only:", micErr);
          stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
          setIsMicEnabled(false);
        }

        if (!isMounted.current) {
          console.log("Component unmounted while waiting for camera. Aborting capture.");
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        console.log("Media access granted, attaching to video element.");
        if (streamRef.current) {
          streamRef.current.getTracks().forEach((t: MediaStreamTrack) => t.stop());
        }
        streamRef.current = stream;
      }

      if (videoElement.srcObject !== stream) {
        videoElement.srcObject = stream;
      }

      videoElement.play().catch(e => console.error("Error playing video:", e));

      // Set up 16kHz PCM microphone streaming if an audio track is present (no audio playback)
      const hasLiveAudioTrack = stream
        .getAudioTracks()
        .some((t) => t.readyState === "live");
      if (hasLiveAudioTrack && !audioContextRef.current) {
        try {
          const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          const audioCtx = new AudioCtx({ sampleRate: 16000 });
          if (audioCtx.state === "suspended") {
            await audioCtx.resume();
          }
          const source = audioCtx.createMediaStreamSource(stream);
          const processor = audioCtx.createScriptProcessor(4096, 1, 1);
          const silentGain = audioCtx.createGain();
          silentGain.gain.value = 0;

          source.connect(processor);
          processor.connect(silentGain);
          silentGain.connect(audioCtx.destination);

          processor.onaudioprocess = (e) => {
            if (!isMicEnabledRef.current || isToolCallPendingRef.current) return;
            const ws = websocketRef.current;
            if (!ws || ws.readyState !== WebSocket.OPEN || !setupCompleteRef.current) return;

            const float32Data = e.inputBuffer.getChannelData(0);
            let sumSquares = 0;
            const int16 = new Int16Array(float32Data.length);
            for (let i = 0; i < float32Data.length; i++) {
              const s = Math.max(-1, Math.min(1, float32Data[i]));
              sumSquares += s * s;
              int16[i] = s * 0x7fff;
            }
            const rms = Math.sqrt(sumSquares / float32Data.length);
            if (rms > 0.018) {
              lastSpeechTimeRef.current = Date.now();
            }

            const bytes = new Uint8Array(int16.buffer);
            let binary = "";
            for (let i = 0; i < bytes.byteLength; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const base64Audio = window.btoa(binary);

            try {
              ws.send(JSON.stringify({
                realtimeInput: {
                  audio: {
                    mimeType: "audio/pcm;rate=16000",
                    data: base64Audio,
                  }
                }
              }));
            } catch {
              // Ignore transient send errors during reconnect
            }
          };

          audioContextRef.current = audioCtx;
          audioProcessorRef.current = processor;
        } catch (audioErr) {
          console.warn("Failed to initialize mic audio pipeline:", audioErr);
        }
      }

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
          // Only trigger a passive movement check when no turn is in progress and user isn't actively speaking.
          if (
            !isTurnInProgressRef.current &&
            lastTurnEndTimeRef.current > 0 &&
            Date.now() - lastTurnEndTimeRef.current >= 4000 &&
            Date.now() - lastSpeechTimeRef.current >= 3000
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
    activeModel,
    isMicEnabled,
    toggleMic,
    connect,
    disconnect,
    captureMedia,
    messages,
    userTranscripts
  };
}
