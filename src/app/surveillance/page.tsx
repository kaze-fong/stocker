"use client";

import { useRef, useEffect, useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useGeminiSurveillance } from "@/hooks/useGeminiSurveillance";
import { useFaceRecognition, RecognizedPerson } from "@/hooks/useFaceRecognition";
import { useMotionTracker } from "@/hooks/useMotionTracker";
import {
  SurveillanceOverlay,
  MovementHighlight,
  ActivePointer,
  OffscreenDirection,
} from "@/components/SurveillanceOverlay";
import { Square, Activity, History, User, Sparkles, Mic, MicOff, Crosshair } from "lucide-react";
import { collection, getDocs, updateDoc, doc, serverTimestamp, addDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { normalizeLocationName, mergeLocationMap } from "@/lib/locations";
import { NormalizedBox, normalizeBoxCandidate } from "@/lib/overlayGeometry";
import {
  captureVideoSnapshotBase64,
  locateItemAndDestination,
  locateSingleItem,
} from "@/lib/geminiGrounding";
import {
  buildStickerMaskAssets,
  extractClientStickerMask,
  StickerMaskAssets,
} from "@/lib/stickerMask";

type LastSeenItem = {
  itemName: string;
  location: string;
  box: NormalizedBox;
  centerX: number;
  centerY: number;
  seenAt: number;
};

const VALID_DIRECTIONS: OffscreenDirection[] = [
  "down",
  "up",
  "left",
  "right",
  "down-left",
  "down-right",
  "up-left",
  "up-right",
];

function parseDirection(raw: unknown): OffscreenDirection {
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase().replace(/\s+/g, "-") as OffscreenDirection;
    if (VALID_DIRECTIONS.includes(normalized)) return normalized;
  }
  return "down";
}

type EventLogEntry = {
  timestamp: string;
  kind: "info" | "person" | "movement" | "pointer" | "success" | "warning" | "error";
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
  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const apiKey = process.env.NEXT_PUBLIC_GEMINI_API_KEY || "";

  const [eventLogs, setEventLogs] = useState<EventLogEntry[]>([]);
  const [highlights, setHighlights] = useState<MovementHighlight[]>([]);
  const [activePointer, setActivePointer] = useState<ActivePointer | null>(null);
  const [currentTime, setCurrentTime] = useState("");
  const [inventoryNames, setInventoryNames] = useState<string[] | null>(null);
  const { modelsReady, persons, activePerson, faceBoxRef, detectFace, trackFaceBox } = useFaceRecognition();
  const activePersonRef = useRef<RecognizedPerson | null>(null);
  const activePointerRef = useRef<ActivePointer | null>(null);
  const lastSeenItemsRef = useRef<Map<string, LastSeenItem>>(new Map());
  const lastLoggedPersonKeyRef = useRef<string | null>(null);

  useEffect(() => {
    activePointerRef.current = activePointer;
  }, [activePointer]);

  const recordItemSpatialMemory = useCallback(
    (itemName: string, location: string, box: NormalizedBox | null) => {
      if (!box) return;
      const key = itemName.trim().toLowerCase();
      const [ymin, xmin, ymax, xmax] = box;
      lastSeenItemsRef.current.set(key, {
        itemName,
        location,
        box,
        centerX: (xmin + xmax) / 2,
        centerY: (ymin + ymax) / 2,
        seenAt: Date.now(),
      });
    },
    []
  );

  const findItemSpatialMemory = useCallback((queryName: string): LastSeenItem | null => {
    const key = queryName.trim().toLowerCase();
    const exact = lastSeenItemsRef.current.get(key);
    if (exact) return exact;
    for (const [k, val] of Array.from(lastSeenItemsRef.current.entries())) {
      if (k.includes(key) || key.includes(k)) {
        return val;
      }
    }
    return null;
  }, []);

  const dismissPointer = useCallback((reason?: string) => {
    setActivePointer((prev) => {
      if (!prev || prev.dismissedAt) return prev;
      return { ...prev, dismissedAt: Date.now() };
    });
    if (reason) {
      addLog({ kind: "info", message: reason });
    }
    setTimeout(() => {
      setActivePointer((prev) => (prev?.dismissedAt ? null : prev));
    }, 380);
  }, []);

  const upsertHighlight = useCallback(
    (
      itemName: string,
      toLocation: string,
      itemBox: NormalizedBox | null,
      locationBox: NormalizedBox | null,
      itemMask: StickerMaskAssets | null = null,
      locationMask: StickerMaskAssets | null = null
    ) => {
      if (!itemBox && !locationBox) return;
      if (itemBox) {
        recordItemSpatialMemory(itemName, toLocation, itemBox);
      }
      const now = Date.now();
      const itemKey = itemName.trim().toLowerCase();
      const next: MovementHighlight = {
        id: `${itemKey}-${now}`,
        itemKey,
        itemName,
        toLocation,
        itemBox,
        locationBox,
        itemMask,
        locationMask,
        createdAt: now,
        expiresAt: now + 5000,
      };
      setHighlights((prev) => [
        ...prev.filter((h) => h.expiresAt > now && h.itemKey !== itemKey),
        next,
      ]);
    },
    [recordItemSpatialMemory]
  );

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
When calling \`move_item\`, also include \`itemBox\` (tight bounding box of ONLY the moved item at its new resting position, excluding objects beneath it) and \`toLocationBox\` (bounding box of the visible destination label or surface area, e.g., "AREA 2") using normalized [ymin, xmin, ymax, xmax] integers on a 0-1000 scale.
When the user asks where an item is (e.g., "Where is the rubik cube?", "Where did I put the 2DS?"), IMMEDIATELY call the \`point_to_item\` tool.
- If the item is currently visible in the camera frame, set \`isVisible: true\` and provide its tight \`targetBox\` ([ymin, xmin, ymax, xmax] on a 0-1000 scale).
- If the item is NOT visible in the current frame (for example, the camera tilted up to the user's face while the item is on the desk below), set \`isVisible: false\`, provide \`offscreenDirection: "down"\` (remember: when looking at a person's face, items on the desk/Area 1/Area 2 are BELOW the camera, NEVER "up"!), and include \`locationName\` (e.g., "Area 2") and approximate \`anchorX\` (0-1000).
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
              },
              itemBox: {
                type: "array",
                items: { type: "integer" },
                description: "Normalized [ymin, xmin, ymax, xmax] (0-1000) bounding box of the moved item at its destination"
              },
              toLocationBox: {
                type: "array",
                items: { type: "integer" },
                description: "Normalized [ymin, xmin, ymax, xmax] (0-1000) bounding box of the destination location label or zone"
              }
            },
            required: ["itemName", "fromLocation", "toLocation", "quantity"]
          }
        },
        {
          name: "point_to_item",
          description: "Display a visual pointing arrow on screen toward a specific item when the user asks where it is.",
          parameters: {
            type: "object",
            properties: {
              itemName: {
                type: "string",
                description: "The exact inventory item name the user is asking about"
              },
              isVisible: {
                type: "boolean",
                description: "True if the item is currently visible in the camera frame, false if off-screen"
              },
              targetBox: {
                type: "array",
                items: { type: "integer" },
                description: "Tight [ymin, xmin, ymax, xmax] (0-1000) bounding box of the item when isVisible is true"
              },
              offscreenDirection: {
                type: "string",
                description: "Direction from current camera view toward where the item was last seen: down, up, left, right, down-left, down-right, up-left, or up-right"
              },
              anchorX: {
                type: "integer",
                description: "Optional 0-1000 horizontal edge hint (0=left, 500=center, 1000=right)"
              },
              anchorY: {
                type: "integer",
                description: "Optional 0-1000 vertical edge hint (0=top, 500=middle, 1000=bottom)"
              },
              locationName: {
                type: "string",
                description: "Last known location label of the item (e.g., Area 2)"
              }
            },
            required: ["itemName", "isVisible"]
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

      // If the user just moved the item we were pointing at, dismiss the pointer
      const currentPointer = activePointerRef.current;
      if (
        currentPointer &&
        !currentPointer.dismissedAt &&
        (currentPointer.itemKey === itemName.trim().toLowerCase() ||
          currentPointer.itemKey.includes(itemName.trim().toLowerCase()) ||
          itemName.trim().toLowerCase().includes(currentPointer.itemKey))
      ) {
        dismissPointer();
      }

      addLog({
        kind: "movement",
        itemName,
        quantity,
        fromLocation,
        toLocation,
      });

      const directItemBox = normalizeBoxCandidate(toolCall.args.itemBox);
      const directLocationBox = normalizeBoxCandidate(toolCall.args.toLocationBox);

      // Run native segmentation mask grounding so the real die-cut Sticker Lift appears cleanly (no square flash)
      const snapshot = videoRef.current
        ? captureVideoSnapshotBase64(videoRef.current, 768)
        : null;
      if (snapshot && apiKey) {
        locateItemAndDestination({
          apiKey,
          imageBase64: snapshot,
          itemName,
          toLocation,
        }).then(async (grounded) => {
          const finalItemBox = grounded.itemBox || directItemBox;
          const finalLocationBox = grounded.locationBox || directLocationBox;
          if (!finalItemBox && !finalLocationBox) return;

          const [geminiItemMask, geminiLocationMask] = await Promise.all([
            grounded.itemMask ? buildStickerMaskAssets(grounded.itemMask) : Promise.resolve(null),
            grounded.locationMask ? buildStickerMaskAssets(grounded.locationMask) : Promise.resolve(null),
          ]);

          // Instant client-side edge-aware cutout fallback whenever Gemini doesn't return a PNG mask
          const itemMaskAssets =
            geminiItemMask ||
            (finalItemBox && videoRef.current
              ? extractClientStickerMask(videoRef.current, finalItemBox)
              : null);
          const locationMaskAssets =
            geminiLocationMask ||
            (finalLocationBox && videoRef.current
              ? extractClientStickerMask(videoRef.current, finalLocationBox)
              : null);

          upsertHighlight(
            itemName,
            toLocation,
            finalItemBox,
            finalLocationBox,
            itemMaskAssets,
            locationMaskAssets
          );
        });
      } else if (directItemBox || directLocationBox) {
        upsertHighlight(itemName, toLocation, directItemBox, directLocationBox);
      }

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

    if (toolCall.name === "point_to_item") {
      const rawItemName = String(toolCall.args.itemName || "Item").trim();
      const isVisible = Boolean(toolCall.args.isVisible);
      const rawLocation = toolCall.args.locationName
        ? normalizeLocationName(String(toolCall.args.locationName))
        : "";
      const memory = findItemSpatialMemory(rawItemName);
      const resolvedLocation = rawLocation || memory?.location || undefined;
      const directBox = normalizeBoxCandidate(toolCall.args.targetBox);
      let direction = parseDirection(toolCall.args.offscreenDirection);

      // Guard: if a face is currently in frame (camera tilted up) and the item was last seen on the desk,
      // never point "up" into the ceiling — the desk is below ("down").
      const faceActive = Boolean(
        faceBoxRef.current && Date.now() - faceBoxRef.current.updatedAt < 1200
      );
      if (faceActive && (direction === "up" || direction === "up-left" || direction === "up-right")) {
        direction = "down";
      }

      const rawAnchorX = Number(toolCall.args.anchorX);
      const rawAnchorY = Number(toolCall.args.anchorY);
      const anchorX = Number.isFinite(rawAnchorX) && rawAnchorX >= 0 && rawAnchorX <= 1000
        ? rawAnchorX
        : memory
          ? memory.centerX
          : 500;
      const anchorY = Number.isFinite(rawAnchorY) && rawAnchorY >= 0 && rawAnchorY <= 1000
        ? rawAnchorY
        : memory
          ? memory.centerY
          : 500;

      const now = Date.now();
      const pointerId = `${rawItemName.toLowerCase()}-${now}`;
      const nextPointer: ActivePointer = {
        id: pointerId,
        itemKey: rawItemName.toLowerCase(),
        itemName: memory?.itemName || rawItemName,
        locationName: resolvedLocation,
        isVisible: isVisible && Boolean(directBox),
        targetBox: isVisible ? directBox : null,
        offscreenDirection: direction,
        anchorX,
        anchorY,
        createdAt: now,
        visibleSince: isVisible && directBox ? now : null,
      };
      setActivePointer(nextPointer);

      if (isVisible && directBox) {
        recordItemSpatialMemory(nextPointer.itemName, resolvedLocation || "", directBox);
      }

      addLog({
        kind: "pointer",
        itemName: nextPointer.itemName,
        toLocation: resolvedLocation,
        message: isVisible
          ? `Pointing to ${nextPointer.itemName}`
          : `Pointing ${direction.replace("-", " ")} toward ${nextPointer.itemName}`,
      });

      // Only run immediate single-item grounding when Gemini Live believes the item IS visible
      if (isVisible) {
        const snapshot = videoRef.current
          ? captureVideoSnapshotBase64(videoRef.current, 512)
          : null;
        if (snapshot && apiKey) {
          locateSingleItem({
            apiKey,
            imageBase64: snapshot,
            itemName: nextPointer.itemName,
          }).then((res) => {
            if (res.isVisible && res.itemBox) {
              recordItemSpatialMemory(nextPointer.itemName, resolvedLocation || "", res.itemBox);
              setActivePointer((prev) => {
                if (!prev || prev.id !== pointerId || prev.dismissedAt) return prev;
                const [ymin, xmin, ymax, xmax] = res.itemBox!;
                return {
                  ...prev,
                  isVisible: true,
                  targetBox: res.itemBox,
                  anchorX: (xmin + xmax) / 2,
                  anchorY: (ymin + ymax) / 2,
                  visibleSince: prev.visibleSince ?? Date.now(),
                };
              });
            } else {
              // Vision check confirmed item is not actually in frame — switch cleanly to off-screen arrow
              setActivePointer((prev) => {
                if (!prev || prev.id !== pointerId || prev.dismissedAt) return prev;
                return {
                  ...prev,
                  isVisible: false,
                  targetBox: null,
                };
              });
            }
          });
        }
      }

      return {
        success: true,
        message: `Visual pointer active for ${nextPointer.itemName} (no audio response needed).`,
      };
    }

    return { success: false, message: "Unknown tool" };
  }, [apiKey, upsertHighlight, dismissPointer, findItemSpatialMemory, recordItemSpatialMemory]);

  const handleStatusChange = useCallback((message: string, kind: "info" | "warning" = "info") => {
    addLog({ kind, message });
  }, []);

  const { isConnected, isMicEnabled, toggleMic, connect, disconnect, captureMedia, messages, userTranscripts } = useGeminiSurveillance({
    apiKey,
    systemInstruction,
    tools,
    onToolCall,
    onStatusChange: handleStatusChange,
    activePersonName: activePerson?.isNamed ? activePerson.label : null
  });

  const { motionBoxRef } = useMotionTracker({
    videoRef,
    faceBoxRef,
    enabled: true,
  });

  // Continuous live re-tracking while camera moves + Gemini touch/pickup dismissal
  useEffect(() => {
    if (!activePointer || activePointer.dismissedAt || !apiKey) return;

    let cancelled = false;
    let inFlight = false;
    const pointerId = activePointer.id;
    const targetName = activePointer.itemName;
    const targetLocation = activePointer.locationName || "";

    const retrackInterval = setInterval(async () => {
      if (cancelled || inFlight) return;
      const current = activePointerRef.current;
      if (!current || current.id !== pointerId || current.dismissedAt) return;

      // Safety timeout after 60 seconds
      if (Date.now() - current.createdAt > 60000) {
        dismissPointer();
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      const snapshot = captureVideoSnapshotBase64(video, 512);
      if (!snapshot) return;

      inFlight = true;
      try {
        const result = await locateSingleItem({
          apiKey,
          imageBase64: snapshot,
          itemName: targetName,
        });
        if (cancelled) return;

        const latest = activePointerRef.current;
        if (!latest || latest.id !== pointerId || latest.dismissedAt) return;

        const visibleDuration = latest.visibleSince ? Date.now() - latest.visibleSince : 0;
        if (result.isTouchedOrPickedUp && visibleDuration >= 800) {
          dismissPointer(`Collected ${targetName}.`);
          return;
        }

        if (result.isVisible && result.itemBox) {
          recordItemSpatialMemory(targetName, targetLocation, result.itemBox);
          const [ymin, xmin, ymax, xmax] = result.itemBox;
          setActivePointer((prev) => {
            if (!prev || prev.id !== pointerId || prev.dismissedAt) return prev;
            return {
              ...prev,
              isVisible: true,
              targetBox: result.itemBox,
              anchorX: (xmin + xmax) / 2,
              anchorY: (ymin + ymax) / 2,
              visibleSince: prev.visibleSince ?? Date.now(),
            };
          });
        } else if (latest.isVisible) {
          // Item left the camera frame while panning — switch back to directional edge arrow
          const faceActive = Boolean(
            faceBoxRef.current && Date.now() - faceBoxRef.current.updatedAt < 1200
          );
          setActivePointer((prev) => {
            if (!prev || prev.id !== pointerId || prev.dismissedAt) return prev;
            return {
              ...prev,
              isVisible: false,
              targetBox: null,
              offscreenDirection: faceActive ? "down" : prev.offscreenDirection,
            };
          });
        }
      } finally {
        inFlight = false;
      }
    }, 450);

    return () => {
      cancelled = true;
      clearInterval(retrackInterval);
    };
  }, [activePointer?.id, activePointer?.dismissedAt, apiKey, dismissPointer, recordItemSpatialMemory, faceBoxRef]);

  // Fast client-side touch detection: if user's hand motion overlaps the pointed item for ~350ms, dismiss immediately
  useEffect(() => {
    if (!activePointer || activePointer.dismissedAt) return;

    let overlapStartMs: number | null = null;
    const checkInterval = setInterval(() => {
      const current = activePointerRef.current;
      const video = videoRef.current;
      const motion = motionBoxRef.current;

      if (
        !current ||
        current.dismissedAt ||
        !current.isVisible ||
        !current.targetBox ||
        !current.visibleSince ||
        !video ||
        video.videoWidth === 0 ||
        video.videoHeight === 0
      ) {
        overlapStartMs = null;
        return;
      }

      const now = Date.now();
      // Grace period after lock-on so initial camera tilt doesn't dismiss immediately
      if (now - current.visibleSince < 1100) {
        overlapStartMs = null;
        return;
      }

      if (!motion || now - motion.updatedAt > 400) {
        overlapStartMs = null;
        return;
      }

      const [ymin, xmin, ymax, xmax] = current.targetBox;
      const tx1 = (xmin / 1000) * video.videoWidth;
      const ty1 = (ymin / 1000) * video.videoHeight;
      const tx2 = (xmax / 1000) * video.videoWidth;
      const ty2 = (ymax / 1000) * video.videoHeight;
      const targetArea = Math.max(1, (tx2 - tx1) * (ty2 - ty1));

      const ix1 = Math.max(tx1, motion.x);
      const iy1 = Math.max(ty1, motion.y);
      const ix2 = Math.min(tx2, motion.x + motion.width);
      const iy2 = Math.min(ty2, motion.y + motion.height);
      const interArea = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1);
      const overlapRatio = interArea / targetArea;

      if (overlapRatio >= 0.25) {
        if (overlapStartMs === null) {
          overlapStartMs = now;
        } else if (now - overlapStartMs >= 350) {
          overlapStartMs = null;
          dismissPointer(`Touched ${current.itemName}.`);
        }
      } else {
        overlapStartMs = null;
      }
    }, 100);

    return () => clearInterval(checkInterval);
  }, [activePointer?.id, activePointer?.dismissedAt, motionBoxRef, dismissPointer]);

  useEffect(() => {
    const prune = setInterval(() => {
      const now = Date.now();
      setHighlights((prev) => {
        const active = prev.filter((h) => h.expiresAt > now);
        return active.length === prev.length ? prev : active;
      });
    }, 1000);
    return () => clearInterval(prune);
  }, []);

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
    if (transcriptEndRef.current) {
      transcriptEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [userTranscripts]);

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
    if (!modelsReady) return;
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
  }, [modelsReady, detectFace]);

  useEffect(() => {
    if (!modelsReady) return;
    const interval = setInterval(() => {
      if (!videoRef.current) return;
      trackFaceBox(videoRef.current);
    }, 200);

    return () => clearInterval(interval);
  }, [modelsReady, trackFaceBox]);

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

      {/* Real-Time Tracking Overlay (Face Circle, 5s Item & Location Boxes, 3D Rose Pointer) */}
      <SurveillanceOverlay
        videoRef={videoRef}
        faceBoxRef={faceBoxRef}
        activePerson={activePerson}
        highlights={highlights}
        activePointer={activePointer}
      />

      {/* UI Overlay */}
      <div className="relative z-10 h-full p-8 flex flex-col justify-between pointer-events-none">

        {/* Header Section */}
        <div className="flex justify-between items-start gap-3 pointer-events-auto">
          <div className="flex items-center flex-wrap gap-3">
            <div className="bg-black/60 px-3.5 py-2.5 rounded border border-green-500/30 flex items-center gap-2 whitespace-nowrap shadow-[0_0_10px_rgba(34,197,94,0.2)]">
              <User className={`w-4 h-4 shrink-0 ${activePerson ? (activePerson.isNamed ? 'text-green-400' : 'text-amber-400') : 'text-neutral-500'}`} />
              <span className={`text-sm ${activePerson ? (activePerson.isNamed ? 'text-green-400 font-bold' : 'text-amber-400') : 'text-neutral-400'}`}>
                {activePerson
                  ? activePerson.label
                  : modelsReady
                    ? 'SCANNING FACE...'
                    : 'LOADING FACE AI...'}
              </span>
            </div>

            <button
              onClick={toggleMic}
              title={isMicEnabled ? "Mute microphone" : "Unmute microphone to ask where items are"}
              className={`bg-black/60 px-3.5 py-2.5 rounded border flex items-center gap-2 whitespace-nowrap transition-colors shadow-[0_0_10px_rgba(34,197,94,0.2)] ${
                isMicEnabled
                  ? "border-rose-500/50 text-rose-300 hover:bg-rose-950/40"
                  : "border-green-500/30 text-neutral-400 hover:bg-green-950/40"
              }`}
            >
              {isMicEnabled ? <Mic className="w-4 h-4 shrink-0 text-rose-400 animate-pulse" /> : <MicOff className="w-4 h-4 shrink-0" />}
              <span className="text-sm">{isMicEnabled ? "ASK VOICE ON" : "MIC MUTED"}</span>
            </button>

            {activePointer && !activePointer.dismissedAt && (
              <button
                onClick={() => dismissPointer()}
                className="bg-blue-950/80 hover:bg-blue-900/80 text-blue-100 px-3.5 py-2.5 rounded border border-blue-500/60 flex items-center gap-2 text-xs font-bold whitespace-nowrap transition-colors shadow-[0_0_12px_rgba(59,130,246,0.35)]"
              >
                <Crosshair className="w-4 h-4 shrink-0 text-blue-400" />
                <span>POINTING: {activePointer.itemName}</span>
                <span className="opacity-70 ml-1">✕</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {currentTime && (
              <div className="hidden lg:block bg-black/60 px-4 py-2 rounded border border-green-500/30 font-bold tracking-widest text-base whitespace-nowrap shadow-[0_0_10px_rgba(34,197,94,0.2)]">
                {currentTime}
              </div>
            )}
            <button
              onClick={() => {
                disconnect();
                router.push("/inventory");
              }}
              className="bg-black/80 hover:bg-green-950 text-green-500 px-6 py-2 rounded font-bold flex items-center gap-2 whitespace-nowrap border border-green-500/50 transition-colors shadow-[0_0_10px_rgba(34,197,94,0.2)]"
            >
              <Square className="w-4 h-4 fill-current" />
              ABORT
            </button>
          </div>
        </div>

        {/* Top-Right User Question Transcript (between ABORT/Clock and Event Feed) */}
        <div className="flex justify-end my-3 pointer-events-none">
          <div className="pointer-events-auto w-full md:w-[24rem] max-h-[24vh] flex flex-col font-sans">
            <h3 className="font-semibold text-neutral-200/85 mb-2 shrink-0 flex items-center justify-between px-1">
              <span className="flex items-center gap-2 text-sm">
                <Mic className={`w-4 h-4 ${isMicEnabled ? "text-rose-400" : "text-neutral-500"}`} />
                <span>{activePerson?.isNamed ? `${activePerson.label} · Voice` : "Voice Transcript"}</span>
              </span>
              <span className="text-[11px] font-normal text-neutral-400 bg-neutral-800/70 px-2 py-0.5 rounded-full">
                {isMicEnabled ? "Listening" : "Muted"}
              </span>
            </h3>

            <div
              className="flex flex-col gap-2 overflow-y-auto min-h-0 pl-2 pb-1 [&::-webkit-scrollbar]:hidden"
              style={{
                maskImage:
                  userTranscripts.length > 1
                    ? "linear-gradient(to bottom, rgba(0,0,0,0.2) 0%, rgba(0,0,0,1) 35%, rgba(0,0,0,1) 100%)"
                    : undefined,
                WebkitMaskImage:
                  userTranscripts.length > 1
                    ? "linear-gradient(to bottom, rgba(0,0,0,0.2) 0%, rgba(0,0,0,1) 35%, rgba(0,0,0,1) 100%)"
                    : undefined,
              }}
            >
              {userTranscripts.length === 0 ? (
                <div className="px-3.5 py-2.5 rounded-2xl rounded-tr-sm text-xs bg-[#202c33]/55 backdrop-blur-md text-neutral-300/75 ml-auto border border-rose-500/25 italic">
                  {isMicEnabled
                    ? 'Ask a question, e.g. "Where is the rubik cube?"'
                    : "Unmute mic to ask questions..."}
                </div>
              ) : (
                userTranscripts.map((entry) => (
                  <div
                    key={entry.id}
                    className="px-3.5 py-2.5 rounded-2xl rounded-tr-sm max-w-[95%] text-sm shadow-md flex flex-col bg-[#202c33]/75 backdrop-blur-md text-[#e9edef] ml-auto border border-rose-500/40"
                  >
                    <span className="text-[11px] font-bold mb-0.5 opacity-80 flex items-center justify-between gap-3 text-rose-300">
                      <span>{activePerson?.isNamed ? activePerson.label : "You"}</span>
                      <span className="text-neutral-400 font-normal">{entry.timestamp}</span>
                    </span>
                    <div className="whitespace-pre-wrap leading-relaxed">
                      {renderHighlightedText(entry.text, knownPersonNames, inventoryNames || [])}
                    </div>
                  </div>
                ))
              )}
              <div ref={transcriptEndRef} />
            </div>
          </div>
        </div>

        {/* Bottom Panels: Gemini Live (Left) + Event Feed (Right) */}
        <div className="flex flex-col md:flex-row justify-between items-end gap-4 pointer-events-none">
          {/* Gemini Live Panel (Left, /live Chat Style) */}
          <div className="pointer-events-auto w-full md:w-[28rem] h-[48vh] flex flex-col justify-end font-sans">
            <h3 className="font-semibold text-neutral-200/85 mb-2 shrink-0 flex items-center justify-between px-1">
              <span className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-blue-300" />
                Gemini Live
              </span>
              <span className="text-xs font-normal text-neutral-400 bg-neutral-800/70 px-2 py-1 rounded-full">
                {messages.length} {messages.length === 1 ? "message" : "messages"}
              </span>
            </h3>

            <div
              className="flex-1 min-h-0 flex flex-col justify-end"
              style={{
                maskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.45) 22%, rgba(0,0,0,1) 44%, rgba(0,0,0,1) 100%)",
                WebkitMaskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.45) 22%, rgba(0,0,0,1) 44%, rgba(0,0,0,1) 100%)",
              }}
            >
              <div className="flex flex-col gap-3 overflow-y-auto max-h-full pr-2 pb-1 [&::-webkit-scrollbar]:hidden">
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
          </div>

          {/* Event Feed Panel (Right, /live Chat Style) */}
          <div className="pointer-events-auto w-full md:w-[28rem] h-[48vh] flex flex-col justify-end font-sans">
            <h3 className="font-semibold text-neutral-200/85 mb-2 shrink-0 flex items-center justify-between px-1">
              <span className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-green-400" />
                Event Feed
              </span>
              <span className="text-xs font-normal text-neutral-400 bg-neutral-800/70 px-2 py-1 rounded-full">
                {eventLogs.length} {eventLogs.length === 1 ? "event" : "events"}
              </span>
            </h3>

            <div
              className="flex-1 min-h-0 flex flex-col justify-end"
              style={{
                maskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.45) 22%, rgba(0,0,0,1) 44%, rgba(0,0,0,1) 100%)",
                WebkitMaskImage:
                  "linear-gradient(to bottom, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.45) 22%, rgba(0,0,0,1) 44%, rgba(0,0,0,1) 100%)",
              }}
            >
              <div className="flex flex-col gap-3 overflow-y-auto max-h-full pl-2 pb-1 [&::-webkit-scrollbar]:hidden">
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
                          : log.kind === "pointer"
                            ? "text-blue-300"
                            : log.kind === "person"
                              ? "text-cyan-300"
                              : "text-emerald-300";

                  const borderColor =
                    log.kind === "warning"
                      ? "border-amber-500/40"
                      : log.kind === "error"
                        ? "border-red-500/40"
                        : log.kind === "pointer"
                          ? "border-blue-500/40"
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
                              : log.kind === "pointer"
                                ? "Pointing Active"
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
                        {log.kind === "pointer" && (
                          <span>
                            Pointing to{" "}
                            <span className={CHIP_STYLES.item}>{log.itemName}</span>
                            {log.toLocation && (
                              <>
                                {" "}at{" "}
                                <span className={CHIP_STYLES.location}>{log.toLocation}</span>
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
      </div>
    </main>
  );
}
