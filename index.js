const fetch = require("node-fetch");
require('dotenv').config();

const JIRA_DOMAIN = process.env.JIRA_DOMAIN || "https://jira.xperi.com";
const ISSUE_KEY = "NIN-49482";
const USERNAME = process.env.JIRA_USERNAME || "aryan.shourie@xperi.com";
const PAT_TOKEN = process.env.PAT_TOKEN; // Personal Access Token from environment

// Validate required environment variables
if (!PAT_TOKEN) {
  console.error('❌ Error: PAT_TOKEN is required. Please set it in your .env file');
  process.exit(1);
}

async function getJiraTicketWithPAT() {
  console.log("Testing Jira API with Personal Access Token...");
  
  try {
    const response = await fetch(`${JIRA_DOMAIN}/rest/api/2/issue/${ISSUE_KEY}`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      console.error("Error fetching Jira issue:", response.status);
      const errorText = await response.text();
      
      if (response.status === 401) {
        console.error("Authentication failed. Please check:");
        console.error("1. Your Personal Access Token is correct and not expired");
        console.error("2. You have permission to access this Jira instance");
        console.error("3. The token has the right scopes/permissions");
      } else if (response.status === 404) {
        console.error("Issue not found. Please check:");
        console.error("1. The issue key is correct:", ISSUE_KEY);
        console.error("2. You have permission to view this issue");
      }
      
      console.error("Response:", errorText.substring(0, 500));
      return;
    }

    console.log("✅ Authentication successful!");
    const data = await response.json();

    // Extract required fields
    const ticketInfo = {
      key: data.key,
      summary: data.fields && data.fields.summary,
      description: data.description
        ? (data.description.content || [])
            .map(function (c) {
              return (c.content || []).map(function (cc) {
                return cc.text;
              }).join(" ");
            })
            .join("\n")
        : "",
      status: data.fields && data.fields.status ? data.fields.status.name : "",
      reporter: data.fields && data.fields.reporter ? data.fields.reporter.displayName : "",
      assignee: data.fields && data.fields.assignee ? data.fields.assignee.displayName : "Unassigned",
      comments: data.fields && data.fields.comment && data.fields.comment.comments
        ? data.fields.comment.comments.map(function (c) {
            return {
              author: c.author ? c.author.displayName : "",
              body: (c.body && c.body.content || []).map(function (b) {
                return (b.content || []).map(function (bb) {
                  return bb.text;
                }).join(" ");
              }).join("\n"),
              created: c.created
            };
          })
        : []
    };

    // console.log('The data is: ', data);

    console.log("\nTicket Information:");
    console.log("==================");
    console.log(JSON.stringify(ticketInfo, null, 2));

  } catch (error) {
    console.error("Network error:", error.message);
  }
}

// Only run if PAT token is provided
if (PAT_TOKEN === "YOUR_PERSONAL_ACCESS_TOKEN_HERE") {
  console.log("❌ Please replace YOUR_PERSONAL_ACCESS_TOKEN_HERE with your actual Personal Access Token.");
  console.log("\nTo get a Personal Access Token:");
  console.log("1. Log into Jira through your browser");
  console.log("2. Go to your Profile → Security (or Personal Access Tokens)");
  console.log("3. Create a new token with appropriate permissions");
  console.log("4. Copy the token and replace the placeholder in this script");
} else {
  getJiraTicketWithPAT();
}