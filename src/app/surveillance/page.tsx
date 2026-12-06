"use client";

import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useGeminiSurveillance } from "@/hooks/useGeminiSurveillance";
import { useFaceRecognition, RecognizedPerson } from "@/hooks/useFaceRecognition";
import { Square, Cctv, Activity, History, User, Sparkles } from "lucide-react";
import { collection, getDocs, updateDoc, doc, serverTimestamp, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { normalizeLocationName, mergeLocationMap } from "@/lib/locations";

type EventLogEntry = {
  timestamp: string;
  kind: "info" | "person" | "movement" | "success" | "warning" | "error";
  message?: string;
  personName?: string;
  itemName?: string;
  quantity?: number;
  fromLocation?: string;
  toLocation?: string;
};

const CHIP_STYLES = {
  person: "inline-flex items-center px-2 py-0.5 mx-0.5 rounded-full text-xs font-semibold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40",
  item: "inline-flex items-center px-2 py-0.5 mx-0.5 rounded-full text-xs font-semibold bg-purple-500/20 text-purple-300 border border-purple-500/40",
  location: "inline-flex items-center px-2 py-0.5 mx-0.5 rounded-full text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40",
};

function renderHighlightedText(
  text: string,
  personNames: string[],
  itemNames: string[]
) {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tokens: { pattern: string; type: "person" | "item" | "location" }[] = [
    ...personNames.filter(Boolean).map((n) => ({ pattern: escaped(n), type: "person" as const })),
    ...itemNames.filter(Boolean).map((n) => ({ pattern: escaped(n), type: "item" as const })),
    { pattern: "\\b(?:Area|Shelf|Zone|Bin|Table)\\s*\\d+\\b", type: "location" as const },
  ];

  if (tokens.length === 0) return text;
  const regex = new RegExp(`(${tokens.map((t) => t.pattern).join("|")})`, "gi");
  const parts = text.split(regex);

  return parts.map((part, idx) => {
    const lower = part.toLowerCase();
    if (personNames.some((n) => n.toLowerCase() === lower)) {
      return <span key={idx} className={CHIP_STYLES.person}>{part}</span>;
    }
    if (itemNames.some((n) => n.toLowerCase() === lower)) {
      return <span key={idx} className={CHIP_STYLES.item}>{part}</span>;
    }
    if (/^(?:area|shelf|zone|bin|table)\s*\d+$/i.test(part)) {
      return <span key={idx} className={CHIP_STYLES.location}>{part}</span>;
    }
    return part;
  });
}

export default function SurveillanceCameraMode() {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const thoughtsEndRef = useRef<HTMLDivElement>(null);
  const apiKey = process.env.NEXT_PUBLIC_GEMINI_API_KEY || "";

  const [eventLogs, setEventLogs] = useState<EventLogEntry[]>([]);
  const [currentTime, setCurrentTime] = useState("");
  const [inventoryNames, setInventoryNames] = useState<string[] | null>(null);
  const { modelsReady, persons, activePerson, detectFace } = useFaceRecognition();
  const activePersonRef = useRef<RecognizedPerson | null>(null);
  const lastLoggedPersonKeyRef = useRef<string | null>(null);

  useEffect(() => {
    activePersonRef.current = activePerson;
  }, [activePerson]);

  useEffect(() => {
    let active = true;
    getDocs(collection(db, "inventory"))
      .then((snapshot) => {
        if (!active) return;
        const names = snapshot.docs
          .map((d) => (d.data().itemName || "").trim())
          .filter(Boolean);
        setInventoryNames(names);
      })
      .catch((err) => {
        console.error("Failed to load inventory names for surveillance:", err);
        if (active) setInventoryNames([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrentTime(new Date().toISOString().replace('T', ' ').substring(0, 19));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const systemInstruction = useMemo(() => {
    const knownItemsList = inventoryNames && inventoryNames.length > 0
      ? `\n\nKnown inventory items (ALWAYS use the exact matching name from this list when calling \`move_item\`):\n${inventoryNames.map((n) => `- ${n}`).join("\n")}`
      : "";

    return `You are a passive warehouse surveillance camera processing real-time video. 
You watch for objects being moved from one surface/location to another. 
When you witness a human moving an item from a source location to a destination location, identify the item, source, destination, and quantity automatically. 
Look for physical labels on shelves, tables, or containers to identify the location names (e.g., "Shelf 1", "Container"). If there are no labels, use a descriptive name like "Table" or "Shelf".
When you confidently see an item being moved, IMMEDIATELY call the \`move_item\` tool.
If an active person's name is provided in the prompt (e.g., "Active person in frame: feng"), always refer to them by that name instead of saying "the person" or "a person".
If you see any movement, you can output a short text description of what you see.${knownItemsList}`;
  }, [inventoryNames]);

  const knownPersonNames = useMemo(
    () => persons.map((p) => p.name).filter((n): n is string => Boolean(n)),
    [persons]
  );

  const addLog = (entry: string | Omit<EventLogEntry, "timestamp">) => {
    const timestamp = new Date().toLocaleTimeString();
    if (typeof entry === "string") {
      setEventLogs((prev) => [...prev, { timestamp, kind: "info", message: entry }]);
    } else {
      setEventLogs((prev) => [...prev, { timestamp, ...entry }]);
    }
  };

  const tools = useMemo(() => [{
    functionDeclarations:
      [
        {
          name: "move_item",
          description: "Update the database when you see an item moved from one location to another.",
          parameters: {
            type: "object",
            properties: {
              itemName: {
                type: "string",
                description: "The name of the item being moved"
              },
              fromLocation: {
                type: "string",
                description: "The source location name, derived from visible labels if possible"
              },
              toLocation: {
                type: "string",
                description: "The destination location name, derived from visible labels if possible"
              },
              quantity: {
                type: "integer",
                description: "The number of items moved"
              },
              personName: {
                type: "string",
                description: "The name of the person moving the item, if known"
              }
            },
            required: ["itemName", "fromLocation", "toLocation", "quantity"]
          }
        }
      ]
  }], []);

  const onToolCall = useCallback(async (toolCall: any) => {
    console.log("TOOL CALLED:", toolCall);
    if (toolCall.name === "move_item") {
      const { itemName, fromLocation: rawFrom, toLocation: rawTo, quantity } = toolCall.args;
      const fromLocation = normalizeLocationName(rawFrom || "");
      const toLocation = normalizeLocationName(rawTo || "");
      addLog({
        kind: "movement",
        itemName,
        quantity,
        fromLocation,
        toLocation,
      });

      try {
        const inventoryRef = collection(db, "inventory");
        const allDocsSnapshot = await getDocs(inventoryRef);

        let matchedDocId = null;
        let locationsMap: Record<string, number> = {};
        let matchedItemName = itemName.trim();

        const searchName = itemName.trim().toLowerCase();

        allDocsSnapshot.forEach(docSnap => {
          const data = docSnap.data();
          const existingName = (data.itemName || "").trim().toLowerCase();

          if (existingName === searchName ||
            (existingName.length > 5 && searchName.length > 5 &&
              (existingName.includes(searchName) || searchName.includes(existingName)))) {
            matchedDocId = docSnap.id;
            locationsMap = data.locations || {};
            matchedItemName = data.itemName;
          }
        });

        if (matchedDocId) {
          // Merge any legacy case-duplicate keys and update normalized locations
          locationsMap = mergeLocationMap(locationsMap);
          const fromQty = locationsMap[fromLocation] || 0;
          const newFromQty = Math.max(0, fromQty - quantity);

          const toQty = locationsMap[toLocation] || 0;
          const newToQty = toQty + quantity;

          locationsMap[fromLocation] = newFromQty;
          locationsMap[toLocation] = newToQty;

          await updateDoc(doc(db, "inventory", matchedDocId), {
            locations: locationsMap,
            lastUpdated: serverTimestamp()
          });

          const currentPerson = activePersonRef.current;
          const resolvedPersonName =
            (currentPerson?.isNamed ? currentPerson.label : "") ||
            (toolCall.args.personName ? String(toolCall.args.personName).trim() : "") ||
            currentPerson?.label ||
            "Unknown";

          await addDoc(collection(db, "stock_movements"), {
            item_name: matchedItemName,
            source: fromLocation,
            destination: toLocation,
            quantity,
            person_id: currentPerson?.id || null,
            person_name: resolvedPersonName,
            timestamp: serverTimestamp(),
            status: "completed"
          });

          addLog({
            kind: "success",
            itemName: matchedItemName,
            personName: resolvedPersonName,
          });
          return { success: true, message: "Logged to database successfully" };
        } else {
          addLog({
            kind: "warning",
            itemName,
            message: `WARNING: Could not find inventory item matching "${itemName}". Movement not logged.`,
          });
          return { success: false, message: "Item not found in inventory" };
        }
      } catch (e) {
        console.error("Error handling tool call", e);
        addLog({ kind: "error", message: "ERROR: Failed to update database." });
        return { success: false, message: "Database error" };
      }
    }
    return { success: false, message: "Unknown tool" };
  }, []); // addLog isn't memoized properly, but we can safely omit it or rely on setEventLogs closure

  const { isConnected, connect, disconnect, captureMedia, messages } = useGeminiSurveillance({
    apiKey,
    systemInstruction,
    tools,
    onToolCall,
    activePersonName: activePerson?.isNamed ? activePerson.label : null
  });

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [eventLogs]);

  useEffect(() => {
    if (thoughtsEndRef.current) {
      thoughtsEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  useEffect(() => {
    if (inventoryNames === null) return;
    connect();
    return () => disconnect();
  }, [inventoryNames, connect, disconnect]);

  useEffect(() => {
    if (isConnected && videoRef.current) {
      captureMedia(videoRef.current);
      addLog("Camera activated. Watching for movement...");
    }
  }, [isConnected, captureMedia]);

  useEffect(() => {
    if (!isConnected || !modelsReady) return;
    const interval = setInterval(async () => {
      if (!videoRef.current) return;
      const result = await detectFace(videoRef.current);
      if (!result) return;

      const logKey = `${result.id}:${result.label}`;
      if (result.isNew) {
        addLog("New unknown person detected & saved. Assign a name in /inventory > People.");
        lastLoggedPersonKeyRef.current = logKey;
      } else if (lastLoggedPersonKeyRef.current !== logKey) {
        if (result.isNamed) {
          addLog({ kind: "person", personName: result.label });
        } else {
          addLog("Unassigned person in frame. Assign a name in /inventory > People.");
        }
        lastLoggedPersonKeyRef.current = logKey;
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [isConnected, modelsReady, detectFace]);

  return (
    <main className="relative min-h-screen w-full h-screen overflow-hidden text-green-500 bg-black font-mono">
      <div className="absolute inset-0 z-0 opacity-40">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover filter grayscale contrast-125"
        />
        {/* Scanline overlay for aesthetic */}
        <div className="absolute inset-0 pointer-events-none bg-[url('data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0IiBoZWlnaHQ9IjQiPjxyZWN0IHdpZHRoPSI0IiBoZWlnaHQ9IjEiIGZpbGw9InJnYmEoMCwwLDAsMC4yKSIvPjwvc3ZnPg==')] opacity-30 mix-blend-overlay"></div>
      </div>

      {/* UI Overlay */}
      <div className="relative z-10 h-full p-8 flex flex-col justify-between pointer-events-none">

        {/* Header Section */}
        <div className="flex justify-between items-start pointer-events-auto">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2 bg-black/60 p-3 rounded border border-green-500/30 shadow-[0_0_10px_rgba(34,197,94,0.2)]">
              <Cctv className="w-6 h-6 text-green-500 animate-[pulse_2s_ease-in-out_infinite]" />
              <div className="flex flex-col">
                <span className="font-bold text-lg leading-none">CAM 01</span>
                <span className="text-xs text-green-700">AI MOVEMENT TRACKING LOGIC </span>
              </div>
            </div>

            <div className="bg-black/60 p-3 rounded border border-green-500/30 flex items-center gap-2 shadow-[0_0_10px_rgba(34,197,94,0.2)]">
              <div className={`w-3 h-3 rounded-full ${isConnected ? 'bg-red-500 animate-[pulse_1s_ease-in-out_infinite]' : 'bg-neutral-600'}`}></div>
              <span className="text-sm">{isConnected ? 'LIVE RECORDING' : 'OFFLINE'}</span>
            </div>

            <div className="bg-black/60 p-3 rounded border border-green-500/30 flex items-center gap-2 shadow-[0_0_10px_rgba(34,197,94,0.2)]">
              <User className={`w-4 h-4 ${activePerson ? (activePerson.isNamed ? 'text-green-400' : 'text-amber-400') : 'text-neutral-500'}`} />
              <span className={`text-sm ${activePerson ? (activePerson.isNamed ? 'text-green-400 font-bold' : 'text-amber-400') : 'text-neutral-400'}`}>
                {activePerson
                  ? activePerson.label
                  : modelsReady
                    ? 'SCANNING FACE...'
                    : 'LOADING FACE AI...'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {currentTime && (
              <div className="hidden lg:block bg-black/60 px-4 py-2 rounded border border-green-500/30 font-bold tracking-widest text-base shadow-[0_0_10px_rgba(34,197,94,0.2)]">
                {currentTime}
              </div>
            )}
            <button
              onClick={() => {
                disconnect();
                router.push("/inventory");
              }}
              className="bg-black/80 hover:bg-green-950 text-green-500 px-6 py-2 rounded font-bold flex items-center gap-2 border border-green-500/50 transition-colors shadow-[0_0_10px_rgba(34,197,94,0.2)]"
            >
              <Square className="w-4 h-4 fill-current" />
              ABORT
            </button>
          </div>
        </div>

        {/* Bottom Panels: Gemini Live (Left) + Event Feed (Right) */}
        <div className="flex flex-col md:flex-row justify-between items-end gap-4 pointer-events-none">
          {/* Gemini Live Panel (Left, /live Chat Style) */}
          <div className="pointer-events-auto w-full md:w-[28rem] max-h-[50vh] flex flex-col justify-end font-sans">
            <h3 className="font-semibold text-neutral-200 mb-3 shrink-0 flex items-center justify-between px-1">
              <span className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-300" />
                Gemini Live
              </span>
              <span className="text-xs font-normal text-neutral-400 bg-neutral-800/80 px-2 py-1 rounded-full">
                {messages.length} {messages.length === 1 ? "message" : "messages"}
              </span>
            </h3>

            <div className="flex flex-col gap-3 overflow-y-auto min-h-0 pr-2 pb-1">
              {messages.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 opacity-50 text-neutral-300 m-auto">
                  <Sparkles className="w-7 h-7 mb-2 text-blue-300" />
                  <p className="italic text-sm text-center">Observing live feed...</p>
                </div>
              ) : (
                messages.map((msg, idx) => {
                  const text = msg.replace(/^Gemini(?:\s*\(Thought\))?:\s*/, "");
                  return (
                    <div
                      key={`msg-${idx}`}
                      className="p-3.5 rounded-2xl max-w-[95%] text-sm shadow-md flex flex-col bg-[#202c33]/75 backdrop-blur-md text-[#e9edef] mr-auto rounded-tl-sm border border-[#2a3942]/80"
                    >
                      <span className="text-[11px] font-bold mb-1 opacity-75 text-blue-300">
                        Gemini Live
                      </span>
                      <div className="whitespace-pre-wrap leading-relaxed">
                        {renderHighlightedText(text, knownPersonNames, inventoryNames || [])}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={thoughtsEndRef} />
            </div>
          </div>

          {/* Event Feed Panel (Right, /live Chat Style) */}
          <div className="pointer-events-auto w-full md:w-[28rem] max-h-[50vh] flex flex-col justify-end font-sans">
            <h3 className="font-semibold text-neutral-200 mb-3 shrink-0 flex items-center justify-between px-1">
              <span className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-green-400" />
                Event Feed
              </span>
              <span className="text-xs font-normal text-neutral-400 bg-neutral-800/80 px-2 py-1 rounded-full">
                {eventLogs.length} {eventLogs.length === 1 ? "event" : "events"}
              </span>
            </h3>

            <div className="flex flex-col gap-3 overflow-y-auto min-h-0 pl-2 pb-1">
              {eventLogs.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 opacity-50 text-neutral-300 m-auto">
                  <History className="w-7 h-7 mb-2 text-green-400" />
                  <p className="italic text-sm text-center">Waiting for movement...</p>
                </div>
              ) : (
                eventLogs.map((log, idx) => {
                  const labelColor =
                    log.kind === "warning"
                      ? "text-amber-300"
                      : log.kind === "error"
                        ? "text-red-400"
                        : log.kind === "success"
                          ? "text-green-300"
                          : log.kind === "person"
                            ? "text-cyan-300"
                            : "text-emerald-300";

                  const borderColor =
                    log.kind === "warning"
                      ? "border-amber-500/40"
                      : log.kind === "error"
                        ? "border-red-500/40"
                        : "border-[#2a3942]/80";

                  return (
                    <div
                      key={`log-${idx}`}
                      className={`p-3.5 rounded-2xl max-w-[95%] text-sm shadow-md flex flex-col bg-[#202c33]/75 backdrop-blur-md text-[#e9edef] ml-auto rounded-tr-sm border ${borderColor}`}
                    >
                      <span className={`text-[11px] font-bold mb-1 opacity-80 flex items-center justify-between gap-3 ${labelColor}`}>
                        <span>
                          {log.kind === "person"
                            ? "Face Recognition"
                            : log.kind === "movement"
                              ? "Movement Detected"
                              : log.kind === "success"
                                ? "Inventory Updated"
                                : log.kind === "warning"
                                  ? "Warning"
                                  : log.kind === "error"
                                    ? "Error"
                                    : "System"}
                        </span>
                        <span className="text-neutral-400 font-normal">{log.timestamp}</span>
                      </span>

                      <div className="whitespace-pre-wrap leading-relaxed">
                        {log.kind === "person" && log.personName && (
                          <span>
                            Recognized person:{" "}
                            <span className={CHIP_STYLES.person}>{log.personName}</span>
                          </span>
                        )}
                        {log.kind === "movement" && (
                          <span>
                            Processing movement: {log.quantity}x{" "}
                            <span className={CHIP_STYLES.item}>{log.itemName}</span> from{" "}
                            <span className={CHIP_STYLES.location}>{log.fromLocation}</span> to{" "}
                            <span className={CHIP_STYLES.location}>{log.toLocation}</span>
                          </span>
                        )}
                        {log.kind === "success" && (
                          <span>
                            Updated{" "}
                            <span className={CHIP_STYLES.item}>{log.itemName}</span>{" "}
                            inventory &amp; logged movement
                            {log.personName && (
                              <>
                                {" "}by{" "}
                                <span className={CHIP_STYLES.person}>{log.personName}</span>
                              </>
                            )}
                            .
                          </span>
                        )}
                        {(log.kind === "info" || log.kind === "warning" || log.kind === "error") && (
                          <span>{log.message}</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
