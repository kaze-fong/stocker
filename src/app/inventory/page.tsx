"use client";

import { useEffect, useState, useMemo } from "react";
import Link from "next/link";
import { collection, onSnapshot, query, orderBy, deleteDoc, doc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { Mic, Search, Filter, PackageSearch, Trash2, ExternalLink, Activity, Download, FileSpreadsheet, FileDown } from "lucide-react";
import { GoogleOAuthProvider, useGoogleLogin } from '@react-oauth/google';

function DashboardContent() {
  const [inventory, setInventory] = useState<any[]>([]);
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

  const handleDelete = async (id: string) => {
    try {
      if (confirm("Are you sure you want to delete this item?")) {
        await deleteDoc(doc(db, "inventory", id));
      }
    } catch (error) {
      console.error("Error deleting item:", error);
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
    <div className="min-h-screen bg-[#0a0a0a] text-neutral-200 p-6 md:p-12 font-sans selection:bg-blue-500/30">
      
      {/* Dynamic Background Glow */}
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none">
        <div className="absolute top-[-20%] left-[-10%] w-[50%] h-[50%] bg-blue-900/20 blur-[120px] rounded-full mix-blend-screen" />
        <div className="absolute bottom-[-20%] right-[-10%] w-[50%] h-[50%] bg-purple-900/10 blur-[120px] rounded-full mix-blend-screen" />
      </div>

      <div className="max-w-7xl mx-auto relative z-10 flex flex-col gap-8">
        
        {/* Header & Navigation */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="flex items-center gap-6">
            <div className="flex items-center gap-4">
              <div>
                <h1 className="text-4xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white to-neutral-400">
                  Inventory Dashboard
                </h1>
                <p className="text-neutral-500 mt-1 font-medium flex items-center gap-2">
                  <Activity className="w-4 h-4" /> Live Tracking
                </p>
              </div>
              <Link href="/live">
                <button className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-500 text-white border border-blue-500 hover:border-blue-400 rounded-xl font-bold transition-all shadow-lg hover:shadow-blue-500/20 group ml-2">
                  <Mic className="w-5 h-5 group-hover:scale-110 transition-transform" />
                  Start Session
                </button>
              </Link>
            </div>
          </div>

          <div className="flex items-center gap-4">
            {/* KPI Widget */}
            <div className="bg-neutral-900/40 backdrop-blur-xl border border-neutral-800/50 py-3 px-5 rounded-2xl flex items-center gap-6 shadow-2xl">
              <div className="flex flex-col">
                <span className="text-neutral-400 text-sm font-semibold uppercase tracking-wider">Total Items</span>
                <span className="text-2xl font-bold text-white">{filteredInventory.length}</span>
              </div>
              <div className="w-px h-10 bg-neutral-800" />
              <div className="flex flex-col">
                <span className="text-neutral-400 text-sm font-semibold uppercase tracking-wider">Total Value</span>
                <span className="text-2xl font-bold text-green-400 flex items-center gap-1">
                  <span className="text-lg">RM</span>
                  {totalValue.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>
            </div>

            {/* Export Buttons Group */}
            <div className="flex gap-2">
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
            .exporting-to-pdf .line-clamp-1 { 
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
                  filteredInventory.map((item) => (
                    <tr key={item.id} className="hover:bg-neutral-800/30 transition-colors group">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-4">
                          <div className="w-12 h-12 rounded-xl bg-white flex items-center justify-center p-1 shrink-0 overflow-hidden shadow-sm border border-neutral-700/50">
                            {item.image ? (
                              <img src={item.image} alt={item.itemName} className="max-w-full max-h-full object-contain" />
                            ) : (
                              <PackageSearch className="w-6 h-6 text-neutral-400" />
                            )}
                          </div>
                          <div>
                            <div className="font-bold text-white text-base">{item.itemName}</div>
                            {item.details && (
                              <div className="text-xs text-neutral-500 mt-1 line-clamp-1 max-w-xs">{item.details}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-6 py-4 text-center">
                        {item.category ? (
                          <span className="inline-block bg-purple-500/10 text-purple-400 text-xs px-3 py-1 rounded-full font-semibold border border-purple-500/20 whitespace-nowrap">
                            {item.category}
                          </span>
                        ) : (
                          <span className="text-neutral-600 text-xs italic">None</span>
                        )}
                      </td>
                      <td className="px-6 py-4 text-right font-medium text-neutral-300">
                        {item.unitPrice ? `RM ${Number(item.unitPrice).toFixed(2)}` : '-'}
                      </td>
                      <td className="px-6 py-4 text-right">
                        <span className="inline-block bg-blue-500/10 text-blue-400 px-3 py-1 rounded-lg font-bold border border-blue-500/20">
                          {item.quantity}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <span className="font-bold text-green-400">
                          RM {(item.quantity * (item.unitPrice || 0)).toFixed(2)}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-center pdf-hide">
                        <div className="flex items-center justify-center gap-3">
                          {item.url ? (
                            <a href={item.url} target="_blank" rel="noreferrer" className="p-2 text-neutral-500 hover:text-blue-400 hover:bg-neutral-800 rounded-lg transition-colors">
                              <ExternalLink className="w-5 h-5" />
                            </a>
                          ) : (
                            <span className="p-2 w-9 h-9 inline-block" />
                          )}
                          <button 
                            onClick={() => handleDelete(item.id)}
                            className="p-2 text-neutral-500 hover:text-red-400 hover:bg-neutral-800 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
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
