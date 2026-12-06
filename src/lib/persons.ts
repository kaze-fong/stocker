import {
  collection,
  addDoc,
  updateDoc,
  deleteDoc,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";

export type PersonRecord = {
  id: string;
  name: string | null;
  status: "unassigned" | "named";
  descriptor: number[];
  snapshotBase64: string;
  firstSeenAt?: any;
  lastSeenAt?: any;
};

const PERSONS_COLLECTION = "persons";

export function euclideanDistance(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    const diff = a[i] - b[i];
    sum += diff * diff;
  }
  return Math.sqrt(sum);
}

export function findBestPersonMatch(
  descriptor: number[],
  persons: PersonRecord[],
  threshold = 0.62
): PersonRecord | null {
  let bestMatch: PersonRecord | null = null;
  let bestDistance = threshold;

  for (const person of persons) {
    if (!Array.isArray(person.descriptor) || person.descriptor.length !== descriptor.length) {
      continue;
    }
    const dist = euclideanDistance(descriptor, person.descriptor);
    if (dist < bestDistance) {
      bestDistance = dist;
      bestMatch = person;
    }
  }

  return bestMatch;
}

export function subscribeToPersons(
  onChange: (persons: PersonRecord[]) => void,
  onError?: (err: Error) => void
): () => void {
  const q = query(collection(db, PERSONS_COLLECTION), orderBy("firstSeenAt", "desc"));
  return onSnapshot(
    q,
    (snapshot) => {
      const list: PersonRecord[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: docSnap.id,
          name: data.name ?? null,
          status: data.status === "named" && data.name ? "named" : "unassigned",
          descriptor: Array.isArray(data.descriptor) ? data.descriptor : [],
          snapshotBase64: data.snapshotBase64 || "",
          firstSeenAt: data.firstSeenAt,
          lastSeenAt: data.lastSeenAt,
        };
      });
      onChange(list);
    },
    (err) => {
      console.error("Failed to subscribe to persons:", err);
      onError?.(err);
    }
  );
}

export async function createUnknownPerson(
  descriptor: number[],
  snapshotBase64: string
): Promise<PersonRecord> {
  const docRef = await addDoc(collection(db, PERSONS_COLLECTION), {
    name: null,
    status: "unassigned",
    descriptor,
    snapshotBase64,
    firstSeenAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(),
  });

  return {
    id: docRef.id,
    name: null,
    status: "unassigned",
    descriptor,
    snapshotBase64,
  };
}

export async function assignPersonName(personId: string, name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;
  await updateDoc(doc(db, PERSONS_COLLECTION, personId), {
    name: trimmed,
    status: "named",
  });
}

export async function updatePersonLastSeen(personId: string): Promise<void> {
  await updateDoc(doc(db, PERSONS_COLLECTION, personId), {
    lastSeenAt: serverTimestamp(),
  });
}

export async function deletePerson(personId: string): Promise<void> {
  await deleteDoc(doc(db, PERSONS_COLLECTION, personId));
}
