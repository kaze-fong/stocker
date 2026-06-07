"use client";

import { useRef, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useGeminiLive } from "@/hooks/useGeminiLive";
import { Camera, Mic, Play, Square, PackageSearch, Trash2, ExternalLink, Table } from "lucide-react";
import { collection, onSnapshot, query, orderBy, getDocs, where, addDoc, updateDoc, doc, serverTimestamp, deleteDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

export default function Home() {
  const router = useRouter();
  const videoRef = useRef<HTMLVideoElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const apiKey = process.env.NEXT_PUBLIC_GEMINI_API_KEY || "";

  const [inventory, setInventory] = useState<any[]>([]);
  const [isInventoryExpanded, setIsInventoryExpanded] = useState(false);

  const handleDelete = async (id: string) => {
    try {
      await deleteDoc(doc(db, "inventory", id));
    } catch (error) {
      console.error("Error deleting item:", error);
    }
  };

  const systemInstruction = `You are a warehouse inventory assistant interacting with the user via video and voice.

CORE WORKFLOW:
1. Identify the item the user shows (brand, model, color) AND actively determine its category (e.g., Food, Toy, Tool, Entertainment, Electronics, Clothing, etc).
2. STRCITLY CHECK THE VIDEO FOR A PRICE TAG on the item. If you see ANY price tag on the item (e.g., a sticker showing RM 4.35), YOU MUST POINT IT OUT AND ASK "I see a price tag for RM X.XX, would you like to use that as the unit price?" DO NOT ask for the price blindly if a tag is visible.
3. If no price tag is visible and the user hasn't mentioned the unit price, ask them for the unit price in RM (Malaysian Ringgit).
4. Ask them how many items to add to inventory.

VERY IMPORTANT:
1. If the item you see ALREADY EXISTS in the current inventory list below, you MUST use the EXACT \`itemName\` from the list. Do not invent a new name.
2. Once you have the item name, details, quantity, and unit price, call the \`update_inventory\` tool and verbally confirm to the user.

Current Inventory List:
${inventory.length > 0 ? inventory.map(i => "- " + i.itemName).join('\n') : "Empty"}`;

  const { isConnected, connect, disconnect, captureMedia, messages, userTranscript } = useGeminiLive({
    apiKey,
    systemInstruction,
    tools: [{
      functionDeclarations: [
        {
          name: "update_inventory",
          description: "Add a new item or update the quantity of an existing item in the warehouse inventory.",
          parameters: {
            type: "object",
            properties: {
              itemName: {
                type: "string",
                description: "The name of the item, e.g. 'Logitech MX Master 3S Mouse'"
              },
              quantity: {
                type: "integer",
                description: "The quantity to add"
              },
              details: {
                type: "string",
                description: "Any extra details like brand, color, or condition"
              },
              unitPrice: {
                type: "number",
                description: "The unit price of the item, e.g. 19.99"
              },
              category: {
                type: "string",
                description: "The category of the item, e.g., Food, Toy, Tool, Entertainment, Electronics"
              }
            },
            required: ["itemName", "quantity", "category"]
          }
        }
      ]
    }],
    onToolCall: async (toolCall) => {
      if (toolCall.name === "update_inventory") {
        console.log("Gemini called update_inventory with:", toolCall.args);
        const { itemName, quantity, details, unitPrice, category } = toolCall.args;

        let itemImage = "";

        // --- Google Custom Search for Official Product Image ---
        try {
          console.log(`Searching for official product image for: ${itemName}`);
          const cx = process.env.NEXT_PUBLIC_GOOGLE_CX || "015354637662819306105:dqyc07c7ik0";
          const query = encodeURIComponent(itemName);
          const searchUrl = `https://customsearch.googleapis.com/customsearch/v1?key=${apiKey}&cx=${cx}&searchType=image&q=${query}&num=1`;

          const searchRes = await fetch(searchUrl);
          if (searchRes.ok) {
            const searchData = await searchRes.json();
            if (searchData.items && searchData.items.length > 0) {
              itemImage = searchData.items[0].link; // The image URL
              console.log("Found product image:", itemImage);
            } else {
              console.log("No images found for this product.");
            }
          } else {
            console.error("Custom Search failed:", await searchRes.text());
          }
        } catch (err) {
          console.error("Error fetching product image:", err);
        }
        // -----------------------------------------------------

        // --- Google Custom Search for Extra Info ---
        let itemUrl = "";
        let itemSnippet = "";
        try {
          console.log(`Searching for product info for: ${itemName}`);
          const cx = process.env.NEXT_PUBLIC_GOOGLE_CX || "015354637662819306105:dqyc07c7ik0";
          const query = encodeURIComponent(itemName);
          const searchUrl = `https://customsearch.googleapis.com/customsearch/v1?key=${apiKey}&cx=${cx}&q=${query}&num=1`;

          const searchRes = await fetch(searchUrl);
          if (searchRes.ok) {
            const searchData = await searchRes.json();
            if (searchData.items && searchData.items.length > 0) {
              itemUrl = searchData.items[0].link || "";
              itemSnippet = searchData.items[0].snippet || "";
              console.log("Found product info:", itemUrl);
            }
          }
        } catch (err) {
          console.error("Error fetching product info:", err);
        }
        // -----------------------------------------------------

        try {
          const inventoryRef = collection(db, "inventory");
          const allDocsSnapshot = await getDocs(inventoryRef);

          let matchedDocId = null;
          let currentQty = 0;
          let matchedItemName = itemName.trim();

          const searchName = itemName.trim().toLowerCase();

          allDocsSnapshot.forEach(docSnap => {
            const data = docSnap.data();
            const existingName = (data.itemName || "").trim().toLowerCase();

            // Match exactly ignoring case, or if one contains the other and is long enough
            if (existingName === searchName ||
              (existingName.length > 5 && searchName.length > 5 &&
                (existingName.includes(searchName) || searchName.includes(existingName)))) {
              matchedDocId = docSnap.id;
              currentQty = data.quantity || 0;
              matchedItemName = data.itemName; // preserve original exact name
            }
          });

          if (matchedDocId) {
            // Update existing
            const updatePayload: any = {
              quantity: currentQty + quantity,
              updatedAt: serverTimestamp()
            };
            if (itemImage) updatePayload.image = itemImage;
            if (unitPrice !== undefined) updatePayload.unitPrice = unitPrice;
            if (category) updatePayload.category = category;
            if (itemUrl) updatePayload.url = itemUrl;
            if (itemSnippet) updatePayload.snippet = itemSnippet;

            await updateDoc(doc(db, "inventory", matchedDocId), updatePayload);
            return { success: true, message: `Updated quantity of ${matchedItemName} by ${quantity}. New total: ${currentQty + quantity}` };
          } else {
            // Add new
            await addDoc(inventoryRef, {
              itemName: matchedItemName,
              quantity,
              details: details || "",
              category: category || "Uncategorized",
              unitPrice: unitPrice || 0,
              image: itemImage,
              url: itemUrl,
              snippet: itemSnippet,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp()
            });
            return { success: true, message: `Added new item: ${matchedItemName} with quantity ${quantity}` };
          }
        } catch (error: any) {
          console.error("Firestore error:", error);
          return { success: false, error: error.message };
        }
      }
      return { error: "Unknown tool" };
    }
  });

  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages]);

  useEffect(() => {
    // Listen to firestore inventory realtime
    const q = query(collection(db, "inventory"), orderBy("updatedAt", "desc"));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const items: any[] = [];
      snapshot.forEach((doc) => items.push({ id: doc.id, ...doc.data() }));
      setInventory(items);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    // Automatically start the session on load
    if (!isConnected) {
      connect();
      // Small timeout to ensure videoRef is populated
      setTimeout(() => {
        if (videoRef.current) {
          captureMedia(videoRef.current);
        }
      }, 100);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main className="relative min-h-screen w-full h-screen overflow-hidden text-white bg-neutral-900">
      <div className="absolute inset-0 z-0">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover"
        />
      </div>

      {/* UI Overlay */}
      <div className="relative z-10 h-full p-8 flex flex-col gap-8 pointer-events-none">

        {/* Top Section */}
        <div className="flex-1 flex flex-col md:flex-row gap-8 pointer-events-none min-h-[40vh] items-start w-full">
          {/* Top Left: Header */}
          {isConnected && (
            <div className={`flex flex-col gap-6 pointer-events-auto w-full transition-all duration-300 ease-in-out ${isInventoryExpanded ? 'flex-[0.8] md:w-auto' : 'max-w-xl'}`}>
              {/* Header Info */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 p-4">
                <div className="flex-1">
                  <h1 className="text-3xl font-bold flex items-center gap-3 whitespace-nowrap [text-shadow:_0_2px_10px_rgb(0_0_0_/_0.8),_0_0_4px_rgb(0_0_0_/_0.8)]">
                    <PackageSearch className="w-8 h-8 text-blue-500 drop-shadow-md" />
                    Inventory Assistant
                  </h1>
                </div>
                <div className="flex gap-4 items-center shrink-0">
                  <div className="bg-red-500 text-white px-4 py-2 rounded-full font-medium flex items-center gap-2 animate-pulse shadow-lg">
                    <Mic className="w-4 h-4" /> Live
                  </div>
                  <button
                    onClick={() => {
                      disconnect();
                      router.push("/inventory");
                    }}
                    className="bg-neutral-800/80 hover:bg-neutral-700 text-white px-6 py-2 rounded-full font-medium flex items-center gap-2 shadow-lg backdrop-blur-md border border-neutral-600"
                  >
                    <Square className="w-4 h-4 fill-current text-red-500" />
                    Stop
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Top Right: Inventory List */}
          {isConnected && (
            <div className={`flex flex-col gap-6 pointer-events-auto self-start max-h-[55vh] transition-all duration-300 ease-in-out shrink-0 ml-auto ${isInventoryExpanded ? 'w-full md:flex-[1.2] md:w-auto' : 'w-[100px]'}`}>
              <div className={`bg-neutral-900/60 backdrop-blur-md rounded-2xl border border-neutral-700/50 flex flex-col max-h-full shadow-2xl transition-all duration-300 ${isInventoryExpanded ? 'p-6' : 'p-3'}`}>
                
                <div 
                  className={`flex items-center justify-between cursor-pointer group ${isInventoryExpanded ? 'mb-6' : 'mb-4'}`}
                  onClick={() => setIsInventoryExpanded(!isInventoryExpanded)}
                >
                  {isInventoryExpanded ? (
                    <div className="flex items-center justify-between w-full">
                      <h2 className="text-2xl font-bold">
                        Current Inventory
                      </h2>
                      <div className="flex items-center gap-3">
                        <Link href="/inventory" onClick={(e) => e.stopPropagation()}>
                          <button className="p-2 rounded-full hover:bg-neutral-800/80 transition-colors text-neutral-400 hover:text-white" title="View Dashboard">
                            <Table className="w-5 h-5" />
                          </button>
                        </Link>
                        <span className="text-sm font-medium bg-neutral-800/80 px-3 py-1 rounded-full text-neutral-300 border border-neutral-700/50">
                          {inventory.length} items
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col items-center gap-2 w-full pt-2" title="Expand Inventory">
                      <PackageSearch className="w-6 h-6 text-neutral-400 group-hover:text-blue-400 transition-colors" />
                      <span className="text-[10px] font-bold bg-neutral-800/80 px-2 py-0.5 rounded-full text-neutral-300 border border-neutral-700/50">
                        {inventory.length}
                      </span>
                    </div>
                  )}
                </div>

                <div className={`overflow-y-auto space-y-4 ${isInventoryExpanded ? 'pr-2' : ''}`}>
                  {inventory.length === 0 ? (
                    <div className={`flex items-center justify-center text-neutral-400 transition-all ${isInventoryExpanded ? 'flex-col py-12 space-y-4' : 'py-6 opacity-50'}`}>
                      <PackageSearch className={`${isInventoryExpanded ? 'w-16 h-16' : 'w-8 h-8'} opacity-30`} />
                      {isInventoryExpanded && <p>No items in inventory yet.</p>}
                    </div>
                  ) : (
                    inventory.map((item) => (
                      <div 
                        key={item.id} 
                        className={`relative bg-neutral-800/60 backdrop-blur-md rounded-xl flex items-center justify-between group hover:bg-neutral-700/60 transition-colors border border-neutral-700/30 ${isInventoryExpanded ? 'gap-4 p-4' : 'flex-col gap-3 p-3 cursor-pointer'}`}
                        onClick={() => {
                           if (!isInventoryExpanded) setIsInventoryExpanded(true);
                        }}
                      >
                        {isInventoryExpanded && (
                          <button
                            onClick={(e) => { e.stopPropagation(); handleDelete(item.id); }}
                            className="absolute -top-2 -right-2 p-2 bg-red-500/90 text-white hover:bg-red-600 rounded-full opacity-0 group-hover:opacity-100 transition-all shadow-lg z-20 scale-90 hover:scale-100"
                            title="Delete Item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {item.image ? (
                          <div className={`shrink-0 rounded-lg overflow-hidden border border-neutral-700/50 ${isInventoryExpanded ? 'w-16 h-16' : 'w-14 h-14'}`}>
                            <img src={item.image} alt={item.itemName} className="w-full h-full object-cover" />
                          </div>
                        ) : (
                          <div className={`shrink-0 bg-neutral-700/50 rounded-lg flex items-center justify-center border border-neutral-600/50 ${isInventoryExpanded ? 'w-16 h-16' : 'w-14 h-14'}`}>
                            <PackageSearch className={`${isInventoryExpanded ? 'w-8 h-8' : 'w-6 h-6'} text-neutral-500`} />
                          </div>
                        )}

                        {isInventoryExpanded && (
                          <div className="flex-1">
                            <div className="flex items-center gap-3">
                              <h4 className="font-semibold text-lg">{item.itemName}</h4>
                              {item.category && (
                                <span className="bg-purple-500/20 text-purple-400 text-xs px-2 py-0.5 rounded-md font-medium border border-purple-500/20">
                                  {item.category}
                                </span>
                              )}
                              {item.unitPrice !== undefined && item.unitPrice > 0 && (
                                <span className="bg-green-500/20 text-green-400 text-xs px-2 py-0.5 rounded-md font-medium border border-green-500/20">
                                  RM {Number(item.unitPrice).toFixed(2)}
                                </span>
                              )}
                            </div>
                            {item.details && (
                              <div className="flex items-center gap-3 mt-1">
                                <p className="text-sm text-neutral-400">{item.details}</p>
                              </div>
                            )}
                            {item.snippet && (
                              <div className="mt-2 text-xs text-neutral-500 line-clamp-2 pr-4">
                                {item.snippet}
                              </div>
                            )}
                            {item.url && (
                              <a href={item.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 mt-1 text-xs text-blue-400 hover:text-blue-300 hover:underline">
                                <ExternalLink className="w-3 h-3" /> View Website
                              </a>
                            )}
                          </div>
                        )}

                        <div className={`bg-blue-500/20 shrink-0 shadow-inner text-blue-300 rounded-lg font-bold text-center border border-blue-500/20 ${isInventoryExpanded ? 'px-4 py-2 text-xl min-w-[3rem]' : 'px-2 py-1 text-sm w-full'}`}>
                          {item.quantity}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Section: Full-width Chat Transcript Overlay */}
      {isConnected && (
        <div className="absolute w-full bottom-0 left-0 right-0 h-[40vh] flex-shrink-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent flex flex-col pointer-events-auto z-20">
          <div className="w-full h-full p-4 md:p-8 flex flex-col justify-end">
            <h3 className="font-semibold text-neutral-200 mb-4 shrink-0 flex items-center justify-between">
              <span>Live Chat</span>
              <span className="text-xs font-normal text-neutral-400 bg-neutral-800/80 px-2 py-1 rounded-full">{messages.length} messages</span>
            </h3>
            <div className="flex flex-col gap-4 overflow-y-auto pr-2 pb-2 h-full">
              {messages.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 opacity-50">
                  <Mic className="w-8 h-8 mb-2" />
                  <p className="italic text-sm text-center">No messages yet.<br />Start speaking to begin.</p>
                </div>
              ) : (
                messages.map((msg, idx) => {
                  const isUser = msg.startsWith('User:');
                  const text = msg.replace(/^(User|Gemini):\s*/, '');
                  return (
                    <div key={idx} className={`p-3.5 rounded-2xl max-w-[85%] text-sm shadow-md flex flex-col ${isUser ? 'bg-[#005c4b]/80 text-[#e9edef] ml-auto rounded-tr-sm border border-[#005c4b]' : 'bg-[#202c33]/90 text-[#e9edef] mr-auto rounded-tl-sm border border-[#2a3942]'}`}>
                      <span className={`text-[11px] font-bold mb-1 opacity-70 ${isUser ? 'text-green-300' : 'text-blue-300'}`}>
                        {isUser ? 'You' : 'Inventory Assistant'}
                      </span>
                      <div className="whitespace-pre-wrap leading-relaxed">{text}</div>
                    </div>
                  );
                })
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
