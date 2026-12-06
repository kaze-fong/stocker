"use client";

import { useState } from "react";
import { X, UserCheck, UserPlus, Trash2, Check, Pencil } from "lucide-react";
import { PersonRecord, assignPersonName, deletePerson } from "@/lib/persons";

type PeopleManagerModalProps = {
  isOpen: boolean;
  onClose: () => void;
  persons: PersonRecord[];
};

function formatTimestamp(ts: any): string {
  if (!ts) return "Just now";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  return date.toLocaleString();
}

export function PeopleManagerModal({ isOpen, onClose, persons }: PeopleManagerModalProps) {
  const [nameInputs, setNameInputs] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);

  if (!isOpen) return null;

  const unassigned = persons.filter((p) => p.status === "unassigned" || !p.name);
  const named = persons.filter((p) => p.status === "named" && p.name);

  const handleAssign = async (personId: string) => {
    const val = (nameInputs[personId] || "").trim();
    if (!val) return;
    setSavingId(personId);
    try {
      await assignPersonName(personId, val);
      setNameInputs((prev) => {
        const next = { ...prev };
        delete next[personId];
        return next;
      });
      setEditingId(null);
    } catch (err) {
      console.error("Failed to assign name:", err);
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (personId: string) => {
    try {
      await deletePerson(personId);
    } catch (err) {
      console.error("Failed to delete person:", err);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-2xl bg-neutral-900 border border-neutral-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-800 bg-neutral-950/60">
          <div className="flex items-center gap-3">
            <UserCheck className="w-5 h-5 text-blue-400" />
            <div>
              <h2 className="text-lg font-bold text-white">Recognized People</h2>
              <p className="text-xs text-neutral-400">
                Assign names to unknown faces detected by surveillance
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Unassigned Section */}
          <div>
            <div className="flex items-center gap-2 mb-3">
              <UserPlus className="w-4 h-4 text-amber-400" />
              <h3 className="text-sm font-semibold uppercase tracking-wider text-amber-400">
                Unassigned Faces ({unassigned.length})
              </h3>
            </div>

            {unassigned.length === 0 ? (
              <div className="text-sm text-neutral-500 bg-neutral-950/40 border border-neutral-800/60 rounded-xl p-4">
                No unassigned faces. New unknown faces seen on surveillance will appear here.
              </div>
            ) : (
              <div className="space-y-3">
                {unassigned.map((person) => (
                  <div
                    key={person.id}
                    className="flex flex-col sm:flex-row sm:items-center gap-4 bg-amber-500/5 border border-amber-500/20 rounded-xl p-3"
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <img
                        src={person.snapshotBase64}
                        alt="Unknown person"
                        className="w-14 h-14 rounded-lg object-cover border border-neutral-700 bg-neutral-950 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-amber-300">Unknown Person</div>
                        <div className="text-xs text-neutral-400">
                          First seen: {formatTimestamp(person.firstSeenAt)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        placeholder="Enter name..."
                        value={nameInputs[person.id] ?? ""}
                        onChange={(e) =>
                          setNameInputs((prev) => ({ ...prev, [person.id]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleAssign(person.id);
                        }}
                        className="bg-neutral-950 border border-neutral-700 focus:border-blue-500 rounded-lg px-3 py-1.5 text-sm text-white outline-none w-40"
                      />
                      <button
                        onClick={() => handleAssign(person.id)}
                        disabled={savingId === person.id || !(nameInputs[person.id] || "").trim()}
                        className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-sm font-semibold rounded-lg transition-colors flex items-center gap-1"
                      >
                        <Check className="w-4 h-4" />
                        Assign
                      </button>
                      <button
                        onClick={() => handleDelete(person.id)}
                        title="Delete"
                        className="p-2 text-neutral-500 hover:text-red-400 hover:bg-neutral-800 rounded-lg transition-colors"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Named Section */}
          <div>
            <div className="flex items-center gap-2 mb-3">
              <UserCheck className="w-4 h-4 text-green-400" />
              <h3 className="text-sm font-semibold uppercase tracking-wider text-green-400">
                Named People ({named.length})
              </h3>
            </div>

            {named.length === 0 ? (
              <div className="text-sm text-neutral-500 bg-neutral-950/40 border border-neutral-800/60 rounded-xl p-4">
                No named people yet.
              </div>
            ) : (
              <div className="space-y-3">
                {named.map((person) => {
                  const isEditing = editingId === person.id;
                  return (
                    <div
                      key={person.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-neutral-950/50 border border-neutral-800 rounded-xl p-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <img
                          src={person.snapshotBase64}
                          alt={person.name || "Person"}
                          className="w-14 h-14 rounded-lg object-cover border border-neutral-700 bg-neutral-950 shrink-0"
                        />
                        <div className="min-w-0">
                          {isEditing ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={nameInputs[person.id] ?? person.name ?? ""}
                                onChange={(e) =>
                                  setNameInputs((prev) => ({
                                    ...prev,
                                    [person.id]: e.target.value,
                                  }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") handleAssign(person.id);
                                }}
                                className="bg-neutral-950 border border-neutral-700 focus:border-blue-500 rounded-lg px-2.5 py-1 text-sm text-white outline-none w-40"
                              />
                              <button
                                onClick={() => handleAssign(person.id)}
                                disabled={savingId === person.id}
                                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold rounded-lg"
                              >
                                Save
                              </button>
                            </div>
                          ) : (
                            <div className="text-sm font-bold text-white truncate">
                              {person.name}
                            </div>
                          )}
                          <div className="text-xs text-neutral-500">
                            Last seen: {formatTimestamp(person.lastSeenAt || person.firstSeenAt)}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => {
                            if (isEditing) {
                              setEditingId(null);
                            } else {
                              setEditingId(person.id);
                              setNameInputs((prev) => ({
                                ...prev,
                                [person.id]: person.name || "",
                              }));
                            }
                          }}
                          title="Rename"
                          className="p-2 text-neutral-400 hover:text-blue-400 hover:bg-neutral-800 rounded-lg transition-colors"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                        <button
                          onClick={() => handleDelete(person.id)}
                          title="Delete"
                          className="p-2 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded-lg transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
