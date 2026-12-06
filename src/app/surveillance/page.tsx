"use client";

import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useGeminiSurveillance } from "@/hooks/useGeminiSurveillance";
import { Square, Cctv, Activity, History } from "lucide-react";
import { collection, getDocs, updateDoc, doc, serverTimestamp, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

export default function SurveillanceCameraMode() {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const apiKey = process.env.NEXT_PUBLIC_GEMINI_API_KEY || "";

  const [eventLogs, setEventLogs] = useState<string[]>([]);
  const [currentTime, setCurrentTime] = useState("");
  const [inventoryNames, setInventoryNames] = useState<string[] | null>(null);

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
If you see any movement, you can output a short text description of what you see.${knownItemsList}`;
  }, [inventoryNames]);

  const addLog = (message: string) => {
    setEventLogs(prev => [...prev, `[${new Date().toLocaleTimeString()}] ${message}`]);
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
      const { itemName, fromLocation, toLocation, quantity } = toolCall.args;
      addLog(`Processing movement: ${quantity}x ${itemName} from ${fromLocation} to ${toLocation}...`);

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
          // Modify locations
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

          await addDoc(collection(db, "stock_movements"), {
            item_name: matchedItemName,
            source: fromLocation,
            destination: toLocation,
            quantity,
            timestamp: serverTimestamp(),
            status: "completed"
          });

          addLog(`SUCCESS: Updated ${matchedItemName} inventory & logged movement.`);
          return { success: true, message: "Logged to database successfully" };
        } else {
          addLog(`WARNING: Could not find inventory item matching "${itemName}". Movement not logged.`);
          return { success: false, message: "Item not found in inventory" };
        }
      } catch (e) {
        console.error("Error handling tool call", e);
        addLog(`ERROR: Failed to update database.`);
        return { success: false, message: "Database error" };
      }
    }
    return { success: false, message: "Unknown tool" };
  }, []); // addLog isn't memoized properly, but we can safely omit it or rely on setEventLogs closure

  const { isConnected, connect, disconnect, captureMedia, messages } = useGeminiSurveillance({
    apiKey,
    systemInstruction,
    tools,
    onToolCall
  });

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [eventLogs, messages]);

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
          </div>

          <div className="flex items-center gap-3">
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

        {/* Timestamp */}
        {currentTime && (
          <div className="absolute top-8 left-1/2 -translate-x-1/2 bg-black/60 px-4 py-1 rounded border border-green-500/30 font-bold tracking-widest text-xl shadow-[0_0_10px_rgba(34,197,94,0.2)]">
            {currentTime}
          </div>
        )}

        {/* Event Logs Sidebar */}
        <div className="pointer-events-auto w-full md:w-96 bg-black/70 backdrop-blur-md rounded-lg border border-green-500/30 h-[45vh] flex flex-col overflow-hidden self-end shadow-[0_0_15px_rgba(34,197,94,0.2)]">
          <div className="bg-green-950/60 p-3 border-b border-green-500/30 flex items-center gap-2">
            <Activity className="w-5 h-5 text-green-400" />
            <h3 className="font-bold text-green-400 tracking-wider">EVENT FEED</h3>
          </div>

          <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-3 text-sm">
            {eventLogs.length === 0 && messages.length === 0 ? (
              <div className="text-green-800 flex flex-col items-center justify-center h-full opacity-60 space-y-3">
                <History className="w-8 h-8" />
                <span>WAITING FOR MOVEMENT...</span>
              </div>
            ) : (
              <>
                {eventLogs.map((log, idx) => (
                  <div key={`log-${idx}`} className="border-l-2 border-green-500 pl-3 py-1 font-mono hover:bg-green-900/20 transition-colors">
                    {log}
                  </div>
                ))}
                {messages.map((msg, idx) => (
                  <div key={`msg-${idx}`} className="border-l-2 border-emerald-400/70 text-emerald-300 pl-3 py-1 font-mono hover:bg-green-900/20 transition-colors">
                    {msg}
                  </div>
                ))}
              </>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>
      </div>
    </main>
  );
}
