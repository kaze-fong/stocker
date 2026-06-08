import { NextRequest, NextResponse } from 'next/server';
import { Client } from '@elastic/elasticsearch';

// Initialize Elasticsearch client
const getElasticClient = () => {
  const url = process.env.ELASTICSEARCH_URL;
  const apiKey = process.env.ELASTICSEARCH_API_KEY;

  if (!url || !apiKey) {
    throw new Error('Elasticsearch credentials are not configured.');
  }

  return new Client({
    node: url,
    auth: { apiKey }
  });
};

const INDEX_NAME = 'inventory';

export async function GET() {
  try {
    const client = getElasticClient();
    
    const indexExists = await client.indices.exists({ index: INDEX_NAME });
    if (!indexExists) {
      return NextResponse.json({ items: [] });
    }

    const result = await client.search({
      index: INDEX_NAME,
      query: { match_all: {} },
      size: 100 // fetch up to 100 items for the UI
    });

    const items = result.hits.hits.map((hit: any) => ({
      id: hit._id,
      ...hit._source,
      // Map elastic fields to UI expected fields
      itemName: hit._source.item_name,
      details: hit._source.description,
      unitPrice: hit._source.price,
    }));

    return NextResponse.json({ items });
  } catch (error: any) {
    console.error('Error fetching from Elastic:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const { itemName, quantity, details, category, unitPrice, image, url, snippet } = await req.json();

    if (!itemName) {
      return NextResponse.json({ error: 'itemName is required' }, { status: 400 });
    }

    const client = getElasticClient();

    const indexExists = await client.indices.exists({ index: INDEX_NAME });
    if (!indexExists) {
      await client.indices.create({ index: INDEX_NAME });
    }

    const matchResult = await client.search({
      index: INDEX_NAME,
      query: {
        match: {
          "item_name": itemName
        }
      }
    });

    let existingDoc = null;
    let existingId = null;

    if (matchResult.hits.hits.length > 0) {
      for (const hit of matchResult.hits.hits as any[]) {
         const sourceName = (hit._source.item_name || "").toLowerCase();
         if (sourceName === itemName.toLowerCase()) {
           existingDoc = hit._source;
           existingId = hit._id;
           break;
         }
      }
      if (!existingId && matchResult.hits.hits[0]) {
         existingDoc = (matchResult.hits.hits[0] as any)._source;
         existingId = (matchResult.hits.hits[0] as any)._id;
      }
    }

    if (existingId) {
      const newQuantity = (existingDoc.quantity || 0) + quantity;
      
      const docToUpdate: any = { quantity: newQuantity };
      if (unitPrice !== undefined) docToUpdate.price = unitPrice;
      if (category) docToUpdate.category = category;
      if (details) docToUpdate.description = details;
      if (image) docToUpdate.image = image;
      if (url) docToUpdate.url = url;
      if (snippet) docToUpdate.snippet = snippet;

      await client.update({
        index: INDEX_NAME,
        id: existingId,
        doc: docToUpdate,
        refresh: true
      });
      
      return NextResponse.json({ success: true, message: `Updated quantity of ${existingDoc.item_name} to ${newQuantity}` });
    } else {
      const docPayload = {
        item_name: itemName,
        quantity: quantity,
        price: unitPrice || 0,
        category: category || "Uncategorized",
        description: details || "",
        image: image || "",
        url: url || "",
        snippet: snippet || "",
        created_at: new Date().toISOString()
      };

      await client.index({
        index: INDEX_NAME,
        document: docPayload,
        refresh: true
      });

      return NextResponse.json({ success: true, message: `Added new item: ${itemName} with quantity ${quantity}` });
    }
  } catch (error: any) {
    console.error('Error updating Elastic:', error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    if (!id) return NextResponse.json({ error: 'id required' }, { status: 400 });

    const client = getElasticClient();
    await client.delete({
      index: INDEX_NAME,
      id: id,
      refresh: true
    });
    return NextResponse.json({ success: true });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
