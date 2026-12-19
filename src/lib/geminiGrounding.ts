import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { NormalizedBox, normalizeBoxCandidate } from "@/lib/overlayGeometry";

const PRIMARY_GROUNDING_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GROUNDING_MODEL = "gemini-3.1-flash-lite";

async function generateGroundingContent(
  ai: GoogleGenAI,
  params: Omit<Parameters<GoogleGenAI["models"]["generateContent"]>[0], "model">
) {
  try {
    return await ai.models.generateContent({
      model: PRIMARY_GROUNDING_MODEL,
      ...params,
    });
  } catch (err) {
    console.warn(`${PRIMARY_GROUNDING_MODEL} failed, retrying with ${FALLBACK_GROUNDING_MODEL}:`, err);
    return await ai.models.generateContent({
      model: FALLBACK_GROUNDING_MODEL,
      ...params,
    });
  }
}

export type GroundingResult = {
  itemBox: NormalizedBox | null;
  locationBox: NormalizedBox | null;
};

export type SingleItemGroundingResult = {
  isVisible: boolean;
  confidence: number;
  itemBox: NormalizedBox | null;
  isTouchedOrPickedUp: boolean;
};

export function captureVideoSnapshotBase64(
  video: HTMLVideoElement,
  maxWidth = 960
): string | null {
  if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
    return null;
  }

  const scale = Math.min(1, maxWidth / video.videoWidth);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.75);
  return dataUrl.split(",")[1] || null;
}

export async function locateItemAndDestination({
  apiKey,
  imageBase64,
  itemName,
  toLocation,
}: {
  apiKey: string;
  imageBase64: string;
  itemName: string;
  toLocation: string;
}): Promise<GroundingResult> {
  if (!apiKey || !imageBase64) {
    return { itemBox: null, locationBox: null };
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const prompt = `Locate two things in this surveillance camera frame and return their tight 2D bounding boxes as [ymin, xmin, ymax, xmax] integers normalized to 0-1000:
1. itemBox: ONLY the physical item "${itemName}" itself at its current resting position. If it is sitting on top of or next to another object (e.g., a handheld console or box), exclude the other object and tightly bound ONLY "${itemName}".
2. locationBox: The visible destination label or surface zone for "${toLocation}" (prefer the printed/handwritten label text like "${toLocation.toUpperCase()}" if visible, otherwise the zone surface).
Return null for either field if not clearly visible in the frame.`;

    const response = await generateGroundingContent(ai, {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "image/jpeg",
                data: imageBase64,
              },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            itemBox: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
              nullable: true,
              description: "Tight [ymin, xmin, ymax, xmax] box (0-1000) around ONLY the target item",
            },
            locationBox: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
              nullable: true,
              description: "Tight [ymin, xmin, ymax, xmax] box (0-1000) for the destination location label or zone",
            },
          },
        },
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        temperature: 0.1,
      },
    });

    const rawText = response.text;
    if (!rawText) return { itemBox: null, locationBox: null };

    const parsed = JSON.parse(rawText);
    return {
      itemBox: normalizeBoxCandidate(parsed.itemBox),
      locationBox: normalizeBoxCandidate(parsed.locationBox),
    };
  } catch (err) {
    console.warn("Gemini spatial grounding fallback failed:", err);
    return { itemBox: null, locationBox: null };
  }
}

export async function locateSingleItem({
  apiKey,
  imageBase64,
  itemName,
}: {
  apiKey: string;
  imageBase64: string;
  itemName: string;
}): Promise<SingleItemGroundingResult> {
  if (!apiKey || !imageBase64) {
    return { isVisible: false, confidence: 0, itemBox: null, isTouchedOrPickedUp: false };
  }

  try {
    const ai = new GoogleGenAI({ apiKey });
    const prompt = `Inspect this camera frame STRICTLY for the physical item "${itemName}".
CRITICAL RULES:
- First decide if "${itemName}" is genuinely, unmistakably visible in this frame.
- If the frame only shows a person's face, torso, shoulder, clothing, wall, or background — or if you are not at least 80% sure — you MUST return isVisible: false, confidence: 0, itemBox: null.
- NEVER guess or draw a box on a person's body, shirt, shoulder, face, or empty background.
- Only when isVisible is true, return itemBox as tight [ymin, xmin, ymax, xmax] integers (0-1000) around ONLY "${itemName}" (excluding objects beneath or beside it).
- Set isTouchedOrPickedUp: true ONLY when isVisible is true AND a human hand/fingers are physically touching, grabbing, or holding "${itemName}".`;

    const response = await generateGroundingContent(ai, {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: "image/jpeg",
                data: imageBase64,
              },
            },
            { text: prompt },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            isVisible: {
              type: Type.BOOLEAN,
              description: "True ONLY if the target item is unmistakably visible in this exact frame",
            },
            confidence: {
              type: Type.NUMBER,
              description: "Confidence score from 0.0 to 1.0 that the exact item is visible at itemBox",
            },
            itemBox: {
              type: Type.ARRAY,
              items: { type: Type.INTEGER },
              nullable: true,
              description: "Tight [ymin, xmin, ymax, xmax] box (0-1000) for the item when isVisible is true, otherwise null",
            },
            isTouchedOrPickedUp: {
              type: Type.BOOLEAN,
              description: "True ONLY if isVisible is true and a human hand is currently touching, grabbing, or holding the item",
            },
          },
          required: ["isVisible", "confidence", "isTouchedOrPickedUp"],
        },
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        temperature: 0.0,
      },
    });

    const rawText = response.text;
    if (!rawText) {
      return { isVisible: false, confidence: 0, itemBox: null, isTouchedOrPickedUp: false };
    }

    const parsed = JSON.parse(rawText);
    const confidence = typeof parsed.confidence === "number" ? parsed.confidence : 0;
    const isVisible = Boolean(parsed.isVisible) && confidence >= 0.78;
    const itemBox = isVisible ? normalizeBoxCandidate(parsed.itemBox) : null;

    return {
      isVisible: Boolean(itemBox),
      confidence,
      itemBox,
      isTouchedOrPickedUp: Boolean(itemBox) && Boolean(parsed.isTouchedOrPickedUp),
    };
  } catch (err) {
    console.warn("Gemini single-item grounding failed:", err);
    return { isVisible: false, confidence: 0, itemBox: null, isTouchedOrPickedUp: false };
  }
}
