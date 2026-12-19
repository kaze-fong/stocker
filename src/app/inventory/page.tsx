"use client";

import { useEffect, useState, useMemo, Fragment } from "react";
import Link from "next/link";
import { collection, onSnapshot, query, orderBy, deleteDoc, doc, limit, getDocs, updateDoc, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Mic, Search, Filter, PackageSearch, Trash2, ExternalLink, Activity, Download, FileSpreadsheet, FileDown, Users, ChevronDown, ChevronRight, MapPin, ArrowRight, RotateCcw } from "lucide-react";
import { GoogleOAuthProvider, useGoogleLogin } from '@react-oauth/google';
import { PersonRecord, subscribeToPersons } from "@/lib/persons";
import { PeopleManagerModal } from "@/components/PeopleManagerModal";
import { mergeLocationMap, normalizeLocationName } from "@/lib/locations";

function DashboardContent() {
  const [inventory, setInventory] = useState<any[]>([]);
  const [movements, setMovements] = useState<any[]>([]);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [persons, setPersons] = useState<PersonRecord[]>([]);
  const [isPeopleModalOpen, setIsPeopleModalOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");

  useEffect(() => {
    const q = query(collection(db, "inventory"), orderBy("updatedAt", "desc"));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setInventory(items);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToPersons(setPersons);
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const q = query(collection(db, "stock_movements"), orderBy("timestamp", "desc"), limit(100));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const list = snapshot.docs.map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }));
      setMovements(list);
    });
    return () => unsubscribe();
  }, []);

  const unassignedCount = useMemo(
    () => persons.filter((p) => p.status === "unassigned" || !p.name).length,
    [persons]
  );

  const handleDelete = async (id: string) => {
    try {
      if (confirm("Are you sure you want to delete this item?")) {
        await deleteDoc(doc(db, "inventory", id));
      }
    } catch (error) {
      console.error("Error deleting item:", error);
    }
  };

  const handleClearPositionHistory = async (item: any) => {
    if (!confirm(`Clear all position & movement history for "${item.itemName}"?`)) {
      return;
    }
    try {
      await updateDoc(doc(db, "inventory", item.id), {
        locations: {},
      });

      const targetName = (item.itemName || "").trim().toLowerCase();
      const snapshot = await getDocs(collection(db, "stock_movements"));
      const batch = writeBatch(db);
      let count = 0;

      snapshot.docs.forEach((docSnap) => {
        const data = docSnap.data();
        if ((data.item_name || "").trim().toLowerCase() === targetName) {
          batch.delete(docSnap.ref);
          count += 1;
        }
      });

      if (count > 0) {
        await batch.commit();
      }
    } catch (error) {
      console.error("Error clearing position history:", error);
    }
  };

  const handleExportCSV = () => {
    // ... (Keep existing CSV logic)
    const headers = ["Item Name", "Category", "Unit Price", "Quantity", "Total Value", "Details", "URL"];
    const rows = filteredInventory.map(item => {
      const escapedName = `"${(item.itemName || "").replace(/"/g, '""')}"`;
      const escapedCategory = `"${(item.category || "").replace(/"/g, '""')}"`;
      const escapedDetails = `"${(item.details || "").replace(/"/g, '""')}"`;
      const escapedUrl = `"${(item.url || "").replace(/"/g, '""')}"`;
      const val = (item.quantity * (item.unitPrice || 0)).toFixed(2);
      return [escapedName, escapedCategory, item.unitPrice || 0, item.quantity, val, escapedDetails, escapedUrl].join(",");
    });

    const csvContent = [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `inventory_export_${new Date().toISOString().split("T")[0]}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const [isExporting, setIsExporting] = useState(false);

  const exportToGoogleSheets = useGoogleLogin({
    scope: "https://www.googleapis.com/auth/spreadsheets",
    onSuccess: async (tokenResponse) => {
      setIsExporting(true);
      try {
        const accessToken = tokenResponse.access_token;
        
        // 1. Create a new Spreadsheet
        const createRes = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            properties: {
              title: `Inventory Export - ${new Date().toLocaleDateString()}`
            }
          })
        });
        const spreadsheet = await createRes.json();
        
        // 2. Prepare Data
        const headers = ["Item Name", "Category", "Unit Price", "Quantity", "Total Value", "Details", "URL"];
        const rows = filteredInventory.map(item => [
          item.itemName || "",
          item.category || "",
          item.unitPrice || 0,
          item.quantity || 0,
          (item.quantity * (item.unitPrice || 0)),
          item.details || "",
          item.url || ""
        ]);
        
        // 3. Update the Spreadsheet
        await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${spreadsheet.spreadsheetId}/values/Sheet1!A1:append?valueInputOption=USER_ENTERED`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${accessToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            values: [headers, ...rows]
          })
        });
        
        alert("Successfully exported to Google Sheets!");
        window.open(spreadsheet.spreadsheetUrl, '_blank');
      } catch (err) {
        console.error("Failed to export to Google Sheets:", err);
        alert("Failed to export. See console for details.");
      } finally {
        setIsExporting(false);
      }
    },
    onError: (errorResponse) => {
      console.error("Login Failed", errorResponse);
      alert("Google OAuth Login Failed.");
      setIsExporting(false);
    }
  });

  const handleExportPDF = () => {
    import('html2pdf.js').then((module) => {
      const html2pdf = (module as any).default || module;
      const element = document.getElementById('inventory-table-container');
      
      if (element) {
        element.classList.add('exporting-to-pdf');
      }

      // Small timeout to allow the browser to paint the new class
      setTimeout(() => {
        const opt = {
          margin:       [0.5, 0.5, 0.5, 0.5], // top, left, bottom, right
          filename:     `inventory_export_${new Date().toISOString().split("T")[0]}.pdf`,
          image:        { type: 'jpeg', quality: 0.98 },
          html2canvas:  { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
          jsPDF:        { unit: 'in', format: 'letter', orientation: 'landscape' }
        };

        html2pdf().set(opt).from(element).save().then(() => {
          if (element) element.classList.remove('exporting-to-pdf');
        });
      }, 100);
      
    }).catch(err => {
      console.error("Failed to load html2pdf", err);
      alert("Failed to export PDF.");
      const element = document.getElementById('inventory-table-container');
      if (element) element.classList.remove('exporting-to-pdf');
    });
  };

  // Extract unique categories
  const categories = useMemo(() => {
    const cats = new Set<string>();
    inventory.forEach(item => {
      if (item.category) cats.add(item.category);
    });
    return ["All", ...Array.from(cats)].sort();
  }, [inventory]);

  // Filter items
  const filteredInventory = useMemo(() => {
    return inventory.filter(item => {
      const matchesSearch = item.itemName.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesCategory = selectedCategory === "All" || item.category === selectedCategory;
      return matchesSearch && matchesCategory;
    });
  }, [inventory, searchQuery, selectedCategory]);

  // Calculate Total Value
  const totalValue = useMemo(() => {
    return filteredInventory.reduce((acc, item) => acc + (item.quantity * (item.unitPrice || 0)), 0);
  }, [filteredInventory]);

  return (
    <div className="min-h-screen bg-[#0a0a0a] text-neutral-200 p-4 sm:p-6 lg:p-10 font-sans selection:bg-blue-500/30">
      
      {/* Dynamic Background Glow */}
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] bg-blue-900/20 blur-[120px] rounded-full mix-blend-screen" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] bg-purple-900/10 blur-[120px] rounded-full mix-blend-screen" />
      </div>

      <div className="max-w-7xl mx-auto relative z-10 flex flex-col gap-6 sm:gap-8">
        
        {/* Header & Navigation */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-5">
          <div className="flex flex-wrap items-center gap-4 sm:gap-5">
            <div className="shrink-0">
              <h1 className="text-2xl sm:text-3xl xl:text-4xl font-extrabold tracking-tight whitespace-nowrap bg-clip-text text-transparent bg-gradient-to-r from-white to-neutral-400">
                Inventory Dashboard
              </h1>
              <p className="text-neutral-500 mt-1 text-sm font-medium flex items-center gap-2 whitespace-nowrap">
                <Activity className="w-4 h-4 shrink-0" /> Live Tracking
              </p>
            </div>
            <div className="flex items-center gap-3">
              <Link href="/live" className="shrink-0">
                <button className="flex items-center gap-2 px-4 sm:px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white border border-blue-500 hover:border-blue-400 rounded-xl font-bold whitespace-nowrap transition-all shadow-lg hover:shadow-blue-500/20 group">
                  <Mic className="w-5 h-5 shrink-0 group-hover:scale-110 transition-transform" />
                  Start Session
                </button>
              </Link>
              <button
                onClick={() => setIsPeopleModalOpen(true)}
                className="relative flex items-center gap-2 px-4 py-2.5 bg-neutral-900/80 hover:bg-neutral-800 text-neutral-200 border border-neutral-700 hover:border-neutral-600 rounded-xl font-semibold whitespace-nowrap shrink-0 transition-all shadow-lg"
              >
                <Users className="w-5 h-5 shrink-0 text-blue-400" />
                People
                {unassignedCount > 0 && (
                  <span className="ml-1 px-2 py-0.5 text-xs font-bold bg-amber-500 text-black rounded-full">
                    {unassignedCount}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between sm:justify-start gap-3 sm:gap-4">
            {/* KPI Widget */}
            <div className="bg-neutral-900/40 backdrop-blur-xl border border-neutral-800/50 py-2.5 px-4 sm:py-3 sm:px-5 rounded-2xl flex items-center gap-4 sm:gap-6 shadow-2xl">
              <div className="flex flex-col shrink-0">
                <span className="text-neutral-400 text-xs sm:text-sm font-semibold uppercase tracking-wider whitespace-nowrap">Total Items</span>
                <span className="text-xl sm:text-2xl font-bold text-white whitespace-nowrap">{filteredInventory.length}</span>
              </div>
              <div className="w-px h-9 sm:h-10 bg-neutral-800 shrink-0" />
              <div className="flex flex-col shrink-0">
                <span className="text-neutral-400 text-xs sm:text-sm font-semibold uppercase tracking-wider whitespace-nowrap">Total Value</span>
                <span className="text-xl sm:text-2xl font-bold text-green-400 flex items-baseline gap-1 whitespace-nowrap">
                  <span className="text-base sm:text-lg">RM</span>
                  {totalValue.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>

            {/* Export Buttons Group */}
            <div className="flex gap-2 shrink-0">
              <button 
                onClick={handleExportPDF}
                className="bg-red-600 hover:bg-red-500 text-white p-3 rounded-2xl shadow-lg border border-red-500 hover:border-red-400 transition-colors flex items-center justify-center group"
                title="Download as PDF"
              >
                <FileDown className="w-6 h-6 group-hover:-translate-y-1 transition-transform" />
              </button>
              <button 
                onClick={() => exportToGoogleSheets()}
                disabled={isExporting}
                className="bg-green-600 hover:bg-green-500 text-white p-3 rounded-2xl shadow-lg border border-green-500 hover:border-green-400 disabled:opacity-50 transition-colors flex items-center justify-center group"
                title="Export directly to Google Sheets"
              >
                {isExporting ? (
                  <Activity className="w-6 h-6 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-6 h-6 group-hover:-translate-y-1 transition-transform" />
                )}
              </button>
              <button 
                onClick={handleExportCSV}
                className="bg-blue-600 hover:bg-blue-500 text-white p-3 rounded-2xl shadow-lg border border-blue-500 hover:border-blue-400 transition-colors flex items-center justify-center group"
                title="Download CSV"
              >
                <Download className="w-6 h-6 group-hover:-translate-y-1 transition-transform" />
              </button>
            </div>
          </div>
        </div>

        {/* Filters and Search */}
        <div className="flex flex-col md:flex-row gap-4 items-center bg-neutral-900/30 backdrop-blur-md border border-neutral-800/50 p-4 rounded-2xl shadow-xl">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-500" />
            <input 
              type="text" 
              placeholder="Search items by name..." 
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-neutral-950/50 border border-neutral-800 text-white rounded-xl py-3 pl-12 pr-4 focus:outline-none focus:ring-2 focus:ring-blue-500/50 transition-all placeholder:text-neutral-600 font-medium tracking-wide"
            />
          </div>
          <div className="relative w-full md:w-64 shrink-0">
            <Filter className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-neutral-500" />
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              className="w-full appearance-none bg-neutral-950/50 border border-neutral-800 text-white rounded-xl py-3 pl-12 pr-10 focus:outline-none focus:ring-2 focus:ring-purple-500/50 transition-all font-medium cursor-pointer"
            >
              {categories.map(cat => (
                <option key={cat} value={cat}>{cat}</option>
              ))}
            </select>
            <div className="absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none">
              <svg className="w-4 h-4 text-neutral-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7"></path></svg>
            </div>
          </div>
        </div>

        {/* Data Table */}
        <div id="inventory-table-container" className="bg-neutral-900/30 backdrop-blur-xl border border-neutral-800/50 rounded-3xl overflow-hidden shadow-2xl p-4">
          <div className="mb-4 hidden pb-2 border-b border-neutral-800" id="pdf-header">
            <h2 className="text-2xl font-bold text-white">Inventory Report</h2>
            <p className="text-neutral-400">Total Items: {filteredInventory.length} | Total Value: RM {totalValue.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
          </div>
          <style dangerouslySetInnerHTML={{__html: `
            .exporting-to-pdf #pdf-header { display: block !important; padding-bottom: 1.5rem !important; }
            .exporting-to-pdf #pdf-header h2 { color: black !important; }
            .exporting-to-pdf #pdf-header p { color: #4b5563 !important; }
            .exporting-to-pdf.bg-neutral-900\\/30 { background: white !important; box-shadow: none !important; border: none !important; padding: 0 !important; }
            .exporting-to-pdf table { color: black !important; }
            .exporting-to-pdf thead tr { background: #f3f4f6 !important; border-bottom: 2px solid #d1d5db !important; }
            .exporting-to-pdf th { color: #374151 !important; font-weight: bold !important; font-size: 11px !important; border: none !important; }
            .exporting-to-pdf tbody tr { background: transparent !important; border-bottom: 1px solid #e5e7eb !important; }
            .exporting-to-pdf td { color: black !important; border: none !important; padding-top: 1.2rem !important; padding-bottom: 1.2rem !important; }
            
            /* Fix line clamp clipping in html2canvas */
            .exporting-to-pdf .line-clamp-1,
            .exporting-to-pdf .line-clamp-2 { 
               display: block !important; 
               -webkit-line-clamp: unset !important; 
               overflow: visible !important; 
               white-space: normal !important; 
               padding-bottom: 4px !important;
            }

            .exporting-to-pdf .text-white { color: black !important; }
            .exporting-to-pdf .text-neutral-500 { color: #6b7280 !important; }
            .exporting-to-pdf .text-neutral-300 { color: black !important; }
            .exporting-to-pdf .text-green-400 { color: #059669 !important; font-weight: bold !important; }
            .exporting-to-pdf td span { background: transparent !important; border: none !important; padding: 0 !important; color: black !important; }
            .exporting-to-pdf td span.text-purple-400 { color: #4f46e5 !important; }
            .exporting-to-pdf td span.text-blue-400 { color: black !important; }
            .exporting-to-pdf .pdf-hide { display: none !important; }
          `}} />
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-neutral-900/80 text-neutral-400 text-xs uppercase tracking-widest font-semibold border-b border-neutral-800">
                  <th className="px-6 py-5 whitespace-nowrap">Item Details</th>
                  <th className="px-6 py-5 whitespace-nowrap text-center">Category</th>
                  <th className="px-6 py-5 whitespace-nowrap text-right">Unit Price</th>
                  <th className="px-6 py-5 whitespace-nowrap text-right">Quantity</th>
                  <th className="px-6 py-5 whitespace-nowrap text-right">Total Value</th>
                  <th className="px-6 py-5 whitespace-nowrap text-center pdf-hide">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800/50">
                {filteredInventory.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-16 text-center text-neutral-500">
                      <PackageSearch className="w-16 h-16 mx-auto mb-4 opacity-20" />
                      <p className="text-lg">No items found matching your filters.</p>
                    </td>
                  </tr>
                ) : (
                  filteredInventory.map((item) => {
                    const isExpanded = expandedItemId === item.id;
                    const itemKey = (item.itemName || "").trim().toLowerCase();
                    const itemMovements = movements
                      .filter((m) => (m.item_name || "").trim().toLowerCase() === itemKey)
                      .slice(0, 10);
                    const locationEntries = Object.entries(mergeLocationMap(item.locations)) as [string, number][];

                    return (
                      <Fragment key={item.id}>
                        <tr
                          onClick={() => setExpandedItemId(isExpanded ? null : item.id)}
                          className="hover:bg-neutral-800/30 transition-colors group cursor-pointer"
                        >
                          <td className="px-4 md:px-6 py-4 min-w-[260px]">
                            <div className="flex items-center gap-3 md:gap-4">
                              <span className="text-neutral-500 group-hover:text-neutral-300 transition-colors shrink-0 pdf-hide">
                                {isExpanded ? (
                                  <ChevronDown className="w-4 h-4" />
                                ) : (
                                  <ChevronRight className="w-4 h-4" />
                                )}
                              </span>
                              <div className="w-12 h-12 rounded-xl bg-white flex items-center justify-center p-1 shrink-0 overflow-hidden shadow-sm border border-neutral-700/50">
                                {item.image ? (
                                  <img src={item.image} alt={item.itemName} className="max-w-full max-h-full object-contain" />
                                ) : (
                                  <PackageSearch className="w-6 h-6 text-neutral-400" />
                                )}
                              </div>
                              <div className="min-w-0 max-w-[220px] sm:max-w-[280px] lg:max-w-[360px]">
                                <div
                                  className="font-bold text-white text-sm sm:text-base line-clamp-2 leading-snug"
                                  title={item.itemName}
                                >
                                  {item.itemName}
                                </div>
                                {item.details && (
                                  <div className="text-xs text-neutral-500 mt-1 line-clamp-1" title={item.details}>
                                    {item.details}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="px-4 md:px-6 py-4 text-center whitespace-nowrap">
                            {item.category ? (
                              <span className="inline-block bg-purple-500/10 text-purple-400 text-xs px-3 py-1 rounded-full font-semibold border border-purple-500/20 whitespace-nowrap">
                                {item.category}
                              </span>
                            ) : (
                              <span className="text-neutral-600 text-xs italic">None</span>
                            )}
                          </td>
                          <td className="px-4 md:px-6 py-4 text-right font-medium text-neutral-300 whitespace-nowrap">
                            {item.unitPrice ? `RM ${Number(item.unitPrice).toFixed(2)}` : '-'}
                          </td>
                          <td className="px-4 md:px-6 py-4 text-right whitespace-nowrap">
                            <span className="inline-block bg-blue-500/10 text-blue-400 px-3 py-1 rounded-lg font-bold border border-blue-500/20">
                              {item.quantity}
                            </span>
                          </td>
                          <td className="px-4 md:px-6 py-4 text-right whitespace-nowrap">
                            <span className="font-bold text-green-400">
                              RM {(item.quantity * (item.unitPrice || 0)).toFixed(2)}
                            </span>
                          </td>
                          <td className="px-4 md:px-6 py-4 text-center whitespace-nowrap pdf-hide">
                            <div className="flex items-center justify-center gap-3">
                              {item.url ? (
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  onClick={(e) => e.stopPropagation()}
                                  className="p-2 text-neutral-500 hover:text-blue-400 hover:bg-neutral-800 rounded-lg transition-colors"
                                >
                                  <ExternalLink className="w-5 h-5" />
                                </a>
                              ) : (
                                <span className="p-2 w-9 h-9 inline-block" />
                              )}
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDelete(item.id);
                                }}
                                title="Delete item"
                                className="p-2 text-neutral-500 hover:text-red-400 hover:bg-neutral-800 rounded-lg transition-colors"
                              >
                                <Trash2 className="w-5 h-5" />
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleClearPositionHistory(item);
                                }}
                                title="Clear position history"
                                className="p-2 text-neutral-500 hover:text-amber-400 hover:bg-neutral-800 rounded-lg transition-colors"
                              >
                                <RotateCcw className="w-5 h-5" />
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-neutral-950/60 pdf-hide">
                            <td colSpan={6} className="px-8 py-5 border-t border-neutral-800/60">
                              <div className="flex flex-col gap-4">
                                {/* Current Locations */}
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5 mr-2">
                                    <MapPin className="w-3.5 h-3.5 text-amber-400" />
                                    Positions:
                                  </span>
                                  {locationEntries.length === 0 ? (
                                    <span className="text-xs text-neutral-500 italic">No recorded positions yet</span>
                                  ) : (
                                    locationEntries.map(([loc, qty]) => (
                                      <span
                                        key={loc}
                                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
                                          qty > 0
                                            ? "bg-amber-500/15 text-amber-300 border-amber-500/30"
                                            : "bg-neutral-900 text-neutral-500 border-neutral-800"
                                        }`}
                                      >
                                        <span>{loc}</span>
                                        <span className="opacity-80">({qty})</span>
                                      </span>
                                    ))
                                  )}
                                </div>

                                {/* Latest 10 Movement Histories */}
                                <div>
                                  <div className="text-xs font-semibold uppercase tracking-wider text-neutral-400 mb-2">
                                    Position History (Latest {Math.min(itemMovements.length, 10)})
                                  </div>
                                  {itemMovements.length === 0 ? (
                                    <div className="text-xs text-neutral-500 italic">
                                      No movement history recorded yet.
                                    </div>
                                  ) : (
                                    <div className="space-y-2">
                                      {itemMovements.map((m) => {
                                        const ts = m.timestamp?.toDate ? m.timestamp.toDate().toLocaleString() : "Just now";
                                        return (
                                          <div
                                            key={m.id}
                                            className="flex flex-wrap items-center justify-between gap-2 bg-neutral-900/60 border border-neutral-800/80 rounded-xl px-3.5 py-2 text-xs"
                                          >
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="font-bold text-blue-400">{m.quantity}x</span>
                                              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                                                {normalizeLocationName(m.source || "")}
                                              </span>
                                              <ArrowRight className="w-3.5 h-3.5 text-neutral-500" />
                                              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-semibold">
                                                {normalizeLocationName(m.destination || "")}
                                              </span>
                                              {m.person_name && (
                                                <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-semibold">
                                                  by {m.person_name}
                                                </span>
                                              )}
                                            </div>
                                            <span className="text-neutral-500">{ts}</span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <PeopleManagerModal
        isOpen={isPeopleModalOpen}
        onClose={() => setIsPeopleModalOpen(false)}
        persons={persons}
      />
    </div>
  );
}

export default function InventoryDashboard() {
  const [clientId, setClientId] = useState<string | null>(null);

  useEffect(() => {
    setClientId(process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID || "");
  }, []);

  if (clientId === null) {
    return <div className="min-h-screen bg-[#0a0a0a]" />; // loading state
  }

  // If no client ID is provided yet, we still render the dashboard, but Google Login will fail conceptually
  // or we can wrap it anyway - react-oauth/google handles empty string gracefully usually by failing login explicitly
  return (
    <GoogleOAuthProvider clientId={clientId || "placeholder"}>
      <DashboardContent />
    </GoogleOAuthProvider>
  );
}
