import { useEffect, useRef, useState, useCallback } from "react";
import {
  PersonRecord,
  subscribeToPersons,
  findBestPersonMatch,
  createUnknownPerson,
  updatePersonLastSeen,
} from "@/lib/persons";

export type RecognizedPerson = {
  id: string;
  label: string;
  isNamed: boolean;
  isNew?: boolean;
};

export type TrackedFaceBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  updatedAt: number;
};

type FaceApiModule = typeof import("@vladmandic/face-api");

function cropFaceThumbnail(
  video: HTMLVideoElement,
  box: { x: number; y: number; width: number; height: number }
): string {
  const padX = box.width * 0.25;
  const padY = box.height * 0.25;
  const sx = Math.max(0, box.x - padX);
  const sy = Math.max(0, box.y - padY);
  const sw = Math.min(video.videoWidth - sx, box.width + padX * 2);
  const sh = Math.min(video.videoHeight - sy, box.height + padY * 2);

  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (!ctx || sw <= 0 || sh <= 0) return "";

  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, 160, 160);
  return canvas.toDataURL("image/jpeg", 0.7);
}

export function useFaceRecognition() {
  const [modelsReady, setModelsReady] = useState(false);
  const [persons, setPersons] = useState<PersonRecord[]>([]);
  const [activePerson, setActivePerson] = useState<RecognizedPerson | null>(null);

  const faceApiRef = useRef<FaceApiModule | null>(null);
  const personsRef = useRef<PersonRecord[]>([]);
  const faceBoxRef = useRef<TrackedFaceBox | null>(null);
  const isDetectingRef = useRef(false);
  const isTrackingBoxRef = useRef(false);
  const isSavingUnknownRef = useRef(false);
  const lastUnknownCreatedRef = useRef(0);
  const consecutiveUnknownRef = useRef(0);
  const lastSeenUpdateRef = useRef<Record<string, number>>({});
  const lastFaceDetectedAtRef = useRef(0);

  useEffect(() => {
    const unsubscribe = subscribeToPersons((list) => {
      personsRef.current = list;
      setPersons(list);

      // Update activePerson label immediately if Admin just assigned a name
      setActivePerson((prev) => {
        if (!prev) return prev;
        const updated = list.find((p) => p.id === prev.id);
        if (!updated) return null;
        const nextLabel = updated.name || "Unknown Person";
        const nextNamed = Boolean(updated.name);
        if (prev.label === nextLabel && prev.isNamed === nextNamed) return prev;
        return { id: updated.id, label: nextLabel, isNamed: nextNamed };
      });
    });

    return () => unsubscribe();
  }, []);

  useEffect(() => {
    let mounted = true;
    async function loadModels() {
      try {
        const faceapi = await import("@vladmandic/face-api");
        await Promise.all([
          faceapi.nets.ssdMobilenetv1.loadFromUri("/models"),
          faceapi.nets.faceLandmark68TinyNet.loadFromUri("/models"),
          faceapi.nets.faceRecognitionNet.loadFromUri("/models"),
        ]);
        if (!mounted) return;
        faceApiRef.current = faceapi;
        setModelsReady(true);
        console.log("Face recognition models loaded.");
      } catch (err) {
        console.error("Failed to load face recognition models:", err);
      }
    }
    loadModels();
    return () => {
      mounted = false;
    };
  }, []);

  const detectFace = useCallback(
    async (video: HTMLVideoElement): Promise<RecognizedPerson | null> => {
      const faceapi = faceApiRef.current;
      if (!faceapi || !modelsReady) return null;
      if (video.readyState < 2 || video.videoWidth === 0) return null;
      if (isDetectingRef.current) return null;

      isDetectingRef.current = true;
      try {
        const options = new faceapi.SsdMobilenetv1Options({
          minConfidence: 0.8,
        });

        const detection = await faceapi
          .detectSingleFace(video, options)
          .withFaceLandmarks(true)
          .withFaceDescriptor();

        const box = detection?.detection.box;
        if (!detection || !box || box.width < 60 || box.height < 60) {
          consecutiveUnknownRef.current = 0;
          if (
            faceBoxRef.current &&
            Date.now() - faceBoxRef.current.updatedAt > 900
          ) {
            faceBoxRef.current = null;
          }
          if (
            lastFaceDetectedAtRef.current > 0 &&
            Date.now() - lastFaceDetectedAtRef.current > 60000
          ) {
            setActivePerson(null);
          }
          return null;
        }

        const detectedAt = Date.now();
        faceBoxRef.current = {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          updatedAt: detectedAt,
        };
        lastFaceDetectedAtRef.current = detectedAt;
        const descriptor = Array.from(detection.descriptor);
        const match = findBestPersonMatch(descriptor, personsRef.current, 0.62);

        if (match) {
          consecutiveUnknownRef.current = 0;
          const now = Date.now();
          if (now - (lastSeenUpdateRef.current[match.id] || 0) > 15000) {
            lastSeenUpdateRef.current[match.id] = now;
            updatePersonLastSeen(match.id).catch((e) =>
              console.error("Failed to update lastSeenAt:", e)
            );
          }

          const recognized: RecognizedPerson = {
            id: match.id,
            label: match.name || "Unknown Person",
            isNamed: Boolean(match.name),
          };
          setActivePerson((prev) =>
            prev?.id === recognized.id && prev?.label === recognized.label
              ? prev
              : recognized
          );
          return recognized;
        }

        // Unknown person: require 2 consecutive unmatched detections + cooldown
        consecutiveUnknownRef.current += 1;
        const now = Date.now();
        if (
          consecutiveUnknownRef.current < 2 ||
          isSavingUnknownRef.current ||
          now - lastUnknownCreatedRef.current < 10000
        ) {
          return null;
        }

        consecutiveUnknownRef.current = 0;
        isSavingUnknownRef.current = true;
        lastUnknownCreatedRef.current = now;
        try {
          const snapshot = cropFaceThumbnail(video, detection.detection.box);
          const created = await createUnknownPerson(descriptor, snapshot);
          const recognized: RecognizedPerson = {
            id: created.id,
            label: "Unknown Person",
            isNamed: false,
            isNew: true,
          };
          setActivePerson(recognized);
          return recognized;
        } finally {
          isSavingUnknownRef.current = false;
        }
      } catch (err) {
        console.error("Face detection error:", err);
        return null;
      } finally {
        isDetectingRef.current = false;
      }
    },
    [modelsReady]
  );

  const trackFaceBox = useCallback(
    async (video: HTMLVideoElement): Promise<TrackedFaceBox | null> => {
      const faceapi = faceApiRef.current;
      if (!faceapi || !modelsReady) return faceBoxRef.current;
      if (video.readyState < 2 || video.videoWidth === 0) return faceBoxRef.current;
      if (isDetectingRef.current || isTrackingBoxRef.current) return faceBoxRef.current;

      isTrackingBoxRef.current = true;
      try {
        const options = new faceapi.SsdMobilenetv1Options({
          minConfidence: 0.65,
        });
        const detection = await faceapi.detectSingleFace(video, options);
        const box = detection?.box;
        const now = Date.now();

        if (!box || box.width < 50 || box.height < 50) {
          if (faceBoxRef.current && now - faceBoxRef.current.updatedAt > 900) {
            faceBoxRef.current = null;
          }
          return faceBoxRef.current;
        }

        const tracked: TrackedFaceBox = {
          x: box.x,
          y: box.y,
          width: box.width,
          height: box.height,
          updatedAt: now,
        };
        faceBoxRef.current = tracked;
        return tracked;
      } catch {
        return faceBoxRef.current;
      } finally {
        isTrackingBoxRef.current = false;
      }
    },
    [modelsReady]
  );

  return {
    modelsReady,
    persons,
    activePerson,
    faceBoxRef,
    detectFace,
    trackFaceBox,
  };
}
