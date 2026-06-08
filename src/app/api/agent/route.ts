import { NextRequest, NextResponse } from 'next/server';
import { SessionsClient } from '@google-cloud/dialogflow-cx';

export async function POST(req: NextRequest) {
  try {
    const { message, sessionId = Math.random().toString(36).substring(7) } = await req.json();

    if (!message) {
      return NextResponse.json({ error: "Message is required" }, { status: 400 });
    }

    const projectId = process.env.AGENT_PROJECT_ID;
    const location = process.env.AGENT_LOCATION;
    const agentId = process.env.AGENT_ID;

    if (!projectId || !location || !agentId) {
      console.error("Missing Agent Builder credentials in .env.local");
      return NextResponse.json({ error: "Missing Agent credentials" }, { status: 500 });
    }

    // Create a sessions client with the correct endpoint and project ID
    const client = new SessionsClient({
      apiEndpoint: `${location}-dialogflow.googleapis.com`,
      projectId: projectId,
    });

    const sessionPath = client.projectLocationAgentSessionPath(
      projectId,
      location,
      agentId,
      sessionId
    );

    console.log(`Sending message to Agent Builder: "${message}"`);

    const request = {
      session: sessionPath,
      queryInput: {
        text: {
          text: message,
        },
        languageCode: 'en',
      },
    };

    const [response] = await client.detectIntent(request);
    
    // Extract the text response from the agent
    let agentText = "";
    if (response.queryResult?.responseMessages) {
      for (const msg of response.queryResult.responseMessages) {
        if (msg.text?.text) {
          agentText += msg.text.text.join(" ") + " ";
        }
      }
    }

    if (!agentText) {
      agentText = "The agent didn't return a text response.";
    }

    return NextResponse.json({ success: true, text: agentText.trim() });
  } catch (error: any) {
    console.error('Error calling Agent Builder:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
