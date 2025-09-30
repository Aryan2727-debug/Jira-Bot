const express = require('express');
const fetch = require('node-fetch');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Configuration from environment variables
const JIRA_DOMAIN = process.env.JIRA_DOMAIN || "https://jira.xperi.com";
const PAT_TOKEN = process.env.PAT_TOKEN;

// Validate required environment variables
if (!PAT_TOKEN) {
  console.error('❌ Error: PAT_TOKEN is required. Please set it in your .env file');
  process.exit(1);
}

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// API endpoint to get recent tickets by escalated team
app.get('/api/recent-tickets', async (req, res) => {
  console.log('Fetching recent tickets from past 30 days...');
  
  try {
    // Calculate date 30 days ago
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const dateString = thirtyDaysAgo.toISOString().split('T')[0]; // YYYY-MM-DD format
    
    // JQL query to get tickets from past 30 days with specific status
    const jqlQuery = `project = NIN AND created >= "${dateString}" AND status = "Pending MobiTV Update" ORDER BY created DESC`;
    const encodedJQL = encodeURIComponent(jqlQuery);
    
    const response = await fetch(`${JIRA_DOMAIN}/rest/api/2/search?jql=${encodedJQL}&maxResults=100&fields=key,summary,created,status,assignee,customfield_*`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      console.error("Error fetching recent tickets:", response.status);
      const errorText = await response.text();
      
      return res.status(response.status).json({
        error: true,
        status: response.status,
        message: errorText.substring(0, 500)
      });
    }

    const data = await response.json();
    console.log(`Found ${data.total} tickets from past 30 days`);
    
    // Group tickets by 'Escalated to' field
    const groupedTickets = groupTicketsByEscalatedTo(data.issues);
    
    res.json({
      success: true,
      total: data.total,
      dateRange: `${dateString} to ${new Date().toISOString().split('T')[0]}`,
      groupedTickets: groupedTickets,
      rawData: data
    });

  } catch (error) {
    console.error("Network error:", error.message);
    res.status(500).json({
      error: true,
      message: error.message
    });
  }
});

// API endpoint to find similar issues
app.get('/api/similar-issues/:issueKey', async (req, res) => {
  const { issueKey } = req.params;
  
  console.log(`Finding similar issues for: ${issueKey}`);
  
  try {
    // First, get the original issue to extract keywords
    const originalIssueResponse = await fetch(`${JIRA_DOMAIN}/rest/api/2/issue/${issueKey}`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!originalIssueResponse.ok) {
      console.error("Error fetching original issue:", originalIssueResponse.status);
      const errorText = await originalIssueResponse.text();
      
      return res.status(originalIssueResponse.status).json({
        error: true,
        status: originalIssueResponse.status,
        message: errorText.substring(0, 500)
      });
    }

    const originalIssue = await originalIssueResponse.json();
    const originalSummary = originalIssue.fields.summary || '';
    const originalDescription = extractDescription(originalIssue.fields) || '';
    
    console.log('Original issue summary:', originalSummary);
    console.log('Original issue description length:', originalDescription.length);
    
    // Extract keywords from summary and description
    const keywords = extractKeywords(originalSummary, originalDescription);
    console.log('Extracted keywords:', keywords);
    
    if (keywords.length === 0) {
      return res.json({
        success: true,
        originalIssue: processTicketData(originalIssue),
        similarIssues: [],
        message: 'No meaningful keywords found to search for similar issues'
      });
    }
    
    // Search for resolved tickets in the past 30 days with similar keywords
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
    const dateString = thirtyDaysAgo.toISOString().split('T')[0];
    
    // Create JQL query to find resolved issues with similar keywords
    const keywordQuery = keywords.map(keyword => `(summary ~ "${keyword}" OR description ~ "${keyword}")`).join(' OR ');
    const jqlQuery = `project = NIN AND resolved >= "${dateString}" AND (${keywordQuery}) AND key != "${issueKey}" ORDER BY resolved DESC`;
    const encodedJQL = encodeURIComponent(jqlQuery);
    
    console.log('Similar issues JQL query:', jqlQuery);
    
    const searchResponse = await fetch(`${JIRA_DOMAIN}/rest/api/2/search?jql=${encodedJQL}&maxResults=20&fields=key,summary,description,status,assignee,resolved,comment`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!searchResponse.ok) {
      console.error("Error searching for similar issues:", searchResponse.status);
      const errorText = await searchResponse.text();
      
      return res.status(searchResponse.status).json({
        error: true,
        status: searchResponse.status,
        message: errorText.substring(0, 500)
      });
    }

    const searchData = await searchResponse.json();
    console.log(`Found ${searchData.total} potential similar issues`);
    
    // Calculate similarity scores and get top matches
    const similarIssues = calculateSimilarity(originalSummary, originalDescription, searchData.issues, keywords)
      .filter(issue => issue.similarityScore > 0.1) // Only include issues with meaningful similarity
      .slice(0, 10); // Limit to top 10 similar issues
    
    console.log(`Filtered to ${similarIssues.length} similar issues`);
    
    // Get detailed information including last 5 comments for each similar issue
    const detailedSimilarIssues = await Promise.all(
      similarIssues.map(async (issue) => {
        try {
          const detailResponse = await fetch(`${JIRA_DOMAIN}/rest/api/2/issue/${issue.key}?fields=key,summary,description,status,assignee,resolved,comment`, {
            method: "GET",
            headers: {
              "Authorization": "Bearer " + PAT_TOKEN,
              "Accept": "application/json"
            }
          });
          
          if (detailResponse.ok) {
            const detailData = await detailResponse.json();
            const processedData = processTicketData(detailData);
            
            // Get last 5 comments
            const last5Comments = processedData.comments ? processedData.comments.slice(-5) : [];
            
            return {
              ...processedData,
              similarityScore: issue.similarityScore,
              matchingKeywords: issue.matchingKeywords,
              last5Comments: last5Comments
            };
          }
        } catch (error) {
          console.error(`Error fetching details for ${issue.key}:`, error);
        }
        return null;
      })
    );
    
    // Filter out any failed requests
    const validSimilarIssues = detailedSimilarIssues.filter(issue => issue !== null);
    
    res.json({
      success: true,
      originalIssue: processTicketData(originalIssue),
      similarIssues: validSimilarIssues,
      searchKeywords: keywords,
      totalFound: searchData.total
    });

  } catch (error) {
    console.error("Network error:", error.message);
    res.status(500).json({
      error: true,
      message: error.message
    });
  }
});

// Test endpoint for API keys
app.get('/api/test-ai', async (req, res) => {
  const results = {
    timestamp: new Date().toISOString(),
    apiKeys: {},
    providers: {}
  };
  
  // Check API key configuration
  results.apiKeys.huggingface = process.env.HUGGINGFACE_API_KEY ? 'Configured' : 'Not configured';
  results.apiKeys.openrouter = process.env.OPENROUTER_API_KEY ? 'Configured' : 'Not configured';
  results.apiKeys.cohere = process.env.COHERE_API_KEY ? 'Configured' : 'Not configured';
  
  // Test OpenRouter if configured
  if (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_API_KEY !== 'sk-or-v1-dummy') {
    try {
      console.log('Testing OpenRouter API...');
      const testResponse = await axios.get(
        'https://openrouter.ai/api/v1/models',
        {
          headers: {
            'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
            'HTTP-Referer': 'http://localhost:3000'
          },
          timeout: 5000
        }
      );
      
      results.providers.openrouter = {
        status: 'Working',
        modelsAvailable: testResponse.data.data ? testResponse.data.data.length : 0,
        freeModels: testResponse.data.data ? 
          testResponse.data.data.filter(model => model.pricing && model.pricing.prompt === '0').length : 0
      };
    } catch (error) {
      results.providers.openrouter = {
        status: 'Error',
        error: error.response?.data || error.message
      };
    }
  }
  
  res.json(results);
});

// API endpoint for AI-powered issue summarizer
app.post('/api/summarize-issue', async (req, res) => {
  const { issueKey } = req.body;
  
  if (!issueKey) {
    return res.status(400).json({
      error: true,
      message: 'Issue key (NIN number) is required'
    });
  }
  
  console.log(`AI Summarizing issue: ${issueKey}`);
  
  try {
    // First, get the issue details
    const issueResponse = await fetch(`${JIRA_DOMAIN}/rest/api/2/issue/${issueKey}`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!issueResponse.ok) {
      console.error("Error fetching issue for summarization:", issueResponse.status);
      const errorText = await issueResponse.text();
      
      return res.status(issueResponse.status).json({
        error: true,
        status: issueResponse.status,
        message: errorText.substring(0, 500)
      });
    }

    const issueData = await issueResponse.json();
    const processedIssue = processTicketData(issueData);
    
    // Get additional context - similar issues, history, etc.
    const context = await gatherIssueContext(issueKey, processedIssue);
    
    // Generate AI summary based on status
    const summary = await generateAISummary(processedIssue, context);
    
    res.json({
      success: true,
      issueKey: issueKey,
      issueDetails: processedIssue,
      context: context,
      aiSummary: summary,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error("Error in AI summarization:", error.message);
    res.status(500).json({
      error: true,
      message: error.message
    });
  }
});

// Function to gather comprehensive context about an issue
async function gatherIssueContext(issueKey, processedIssue) {
  const context = {
    similarResolvedIssues: [],
    workHistory: [],
    statusInfo: {},
    actionsTaken: []
  };
  
  try {
    // Get similar resolved issues for context
    const keywords = extractKeywords(processedIssue.summary || '', processedIssue.description || '');
    if (keywords.length > 0) {
      const thirtyDaysAgo = new Date();
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 90); // Look back 90 days for more context
      const dateString = thirtyDaysAgo.toISOString().split('T')[0];
      
      const keywordQuery = keywords.slice(0, 3).map(keyword => `(summary ~ "${keyword}" OR description ~ "${keyword}")`).join(' OR ');
      const jqlQuery = `project = NIN AND resolved >= "${dateString}" AND (${keywordQuery}) AND key != "${issueKey}" ORDER BY resolved DESC`;
      const encodedJQL = encodeURIComponent(jqlQuery);
      
      const similarResponse = await fetch(`${JIRA_DOMAIN}/rest/api/2/search?jql=${encodedJQL}&maxResults=5&fields=key,summary,description,status,resolution,resolved`, {
        method: "GET",
        headers: {
          "Authorization": "Bearer " + PAT_TOKEN,
          "Accept": "application/json"
        }
      });
      
      if (similarResponse.ok) {
        const similarData = await similarResponse.json();
        context.similarResolvedIssues = similarData.issues.map(issue => ({
          key: issue.key,
          summary: issue.fields.summary,
          resolution: issue.fields.resolution ? issue.fields.resolution.name : 'Unknown',
          resolved: issue.fields.resolved
        }));
      }
    }
    
    // Analyze status and extract work history from comments
    context.statusInfo = {
      current: processedIssue.status,
      isPendingMobitvUpdate: processedIssue.status === 'Pending MobiTV Update',
      isResolved: ['Resolved', 'Closed', 'Done'].includes(processedIssue.status)
    };
    
    // Extract actions taken from comments
    if (processedIssue.comments && processedIssue.comments.length > 0) {
      context.actionsTaken = processedIssue.comments.map(comment => ({
        author: comment.author,
        date: comment.created,
        action: comment.body,
        isRecent: new Date(comment.created) > new Date(Date.now() - 7 * 24 * 60 * 60 * 1000) // Last 7 days
      }));
      
      // Extract work history (chronological order)
      context.workHistory = processedIssue.comments
        .sort((a, b) => new Date(a.created) - new Date(b.created))
        .map(comment => `${new Date(comment.created).toLocaleDateString()}: ${comment.author} - ${comment.body.substring(0, 200)}${comment.body.length > 200 ? '...' : ''}`);
    }
    
  } catch (error) {
    console.error('Error gathering issue context:', error);
  }
  
  return context;
}

// Function to generate AI summary using free AI APIs
async function generateAISummary(issue, context) {
  const summary = {
    overview: '',
    currentStatus: '',
    workDone: '',
    nextSteps: '',
    recommendation: '',
    aiProvider: '',
    error: null
  };
  
  try {
    // Prepare the prompt based on issue status
    const prompt = createSummaryPrompt(issue, context);
    
    // Try multiple free AI APIs in order of preference
    const aiResponse = await callAIAPI(prompt);
    
    if (aiResponse.success) {
      const parsedSummary = parseAIResponse(aiResponse.response, issue, context);
      return { ...summary, ...parsedSummary, aiProvider: aiResponse.provider };
    } else {
      // Fallback to rule-based summary if AI fails
      return createRuleBasedSummary(issue, context);
    }
    
  } catch (error) {
    console.error('Error generating AI summary:', error);
    return createRuleBasedSummary(issue, context);
  }
}

// Function to create a well-structured prompt for AI
function createSummaryPrompt(issue, context) {
  const statusSpecificInstructions = issue.status === 'Pending MobiTV Update' 
    ? `This issue is currently in "Pending MobiTV Update" status. Focus on:
       - What the developer team needs to understand
       - What actions are expected from MobiTV
       - Clear expectations and next steps`
    : `This issue is in "${issue.status}" status. Focus on:
       - What has been done so far to resolve this issue
       - Current blockers or challenges
       - Next steps needed for resolution`;

  return `You are a technical issue summarizer for a development team. Please analyze this Jira issue and provide a clear, concise summary.

**Issue Details:**
- Key: ${issue.key}
- Summary: ${issue.summary || 'No summary'}
- Description: ${issue.description || 'No description'}
- Status: ${issue.status}
- Assignee: ${issue.assignee}

**Work History:**
${context.workHistory.length > 0 ? context.workHistory.join('\n') : 'No work history available'}

**Recent Actions:**
${context.actionsTaken.filter(action => action.isRecent).map(action => `${action.date}: ${action.author} - ${action.action.substring(0, 150)}`).join('\n') || 'No recent actions'}

**Similar Resolved Issues:**
${context.similarResolvedIssues.map(similar => `${similar.key}: ${similar.summary} (Resolved: ${similar.resolution})`).join('\n') || 'No similar resolved issues found'}

**Instructions:**
${statusSpecificInstructions}

Please provide a structured summary with these sections:
1. **Overview**: Brief description of the issue in simple terms
2. **Current Status**: What stage the issue is in and why
3. **Work Done**: Summary of actions taken so far
4. **Next Steps**: What needs to happen next
5. **Recommendation**: Your recommendation for moving forward

Keep the summary clear, concise, and actionable. Focus on helping the development team understand the situation quickly.`;
}

// Function to call AI APIs (with fallback chain)
async function callAIAPI(prompt) {
  // List of free AI APIs to try (in order of preference)
  const aiProviders = [
    {
      name: 'Hugging Face',
      call: async () => await callHuggingFaceAPI(prompt)
    },
    {
      name: 'OpenRouter (Free)',
      call: async () => await callOpenRouterAPI(prompt)
    },
    {
      name: 'Cohere',
      call: async () => await callCohereAPI(prompt)
    },
    {
      name: 'AI/ML API',
      call: async () => await callAIMLAPI(prompt)
    },
    {
      name: 'Free AI Service',
      call: async () => await callFreeAIService(prompt)
    }
  ];
  
  for (const provider of aiProviders) {
    try {
      console.log(`Trying AI provider: ${provider.name}`);
      const response = await provider.call();
      if (response && response.length > 50) {
        console.log(`✅ ${provider.name} succeeded with ${response.length} characters`);
        return { success: true, response: response, provider: provider.name };
      } else {
        console.log(`⚠️ ${provider.name} returned insufficient content`);
      }
    } catch (error) {
      console.error(`❌ ${provider.name} API failed:`, error.message);
      continue;
    }
  }
  
  return { success: false, error: 'All AI providers failed' };
}

// Hugging Face API call
async function callHuggingFaceAPI(prompt) {
  try {
    // Try multiple models in order of preference
    const models = [
      'microsoft/DialoGPT-large',  // Conversational AI
      'facebook/blenderbot-400M-distill',  // Dialogue model
      'gpt2',  // Fallback text generation
      'distilgpt2'  // Smaller, faster model
    ];
    
    for (const model of models) {
      try {
        console.log(`Trying Hugging Face model: ${model}`);
        
        const response = await axios.post(
          `https://api-inference.huggingface.co/models/${model}`,
          {
            inputs: prompt.substring(0, 800), // Limit prompt length for better results
            parameters: {
              max_new_tokens: 300,
              temperature: 0.7,
              do_sample: true,
              top_p: 0.9,
              return_full_text: false
            }
          },
          {
            headers: {
              'Authorization': `Bearer ${process.env.HUGGINGFACE_API_KEY || 'hf_dummy'}`,
              'Content-Type': 'application/json'
            },
            timeout: 15000
          }
        );
        
        console.log(`Model ${model} response:`, response.data);
        
        // Handle different response formats
        if (response.data && Array.isArray(response.data) && response.data[0]) {
          const result = response.data[0];
          if (result.generated_text) {
            return result.generated_text;
          } else if (result.summary_text) {
            return result.summary_text;
          } else if (typeof result === 'string') {
            return result;
          }
        } else if (response.data && typeof response.data === 'string') {
          return response.data;
        }
        
        console.log(`Model ${model} didn't return usable text, trying next model...`);
        continue;
        
      } catch (modelError) {
        console.log(`Model ${model} failed: ${modelError.message}`);
        continue;
      }
    }
    
    // If all models fail, try the summarization API
    console.log('Trying Hugging Face summarization pipeline...');
    const summaryResponse = await axios.post(
      'https://api-inference.huggingface.co/models/facebook/bart-large-cnn',
      {
        inputs: prompt.substring(0, 1000),
        parameters: {
          max_length: 300,
          min_length: 50
        }
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.HUGGINGFACE_API_KEY || 'hf_dummy'}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );
    
    if (summaryResponse.data && summaryResponse.data[0] && summaryResponse.data[0].summary_text) {
      return "SUMMARY: " + summaryResponse.data[0].summary_text;
    }
    
    return null;
  } catch (error) {
    console.log('Hugging Face API full error:', error.response?.data || error.message);
    throw new Error(`Hugging Face API error: ${error.message}`);
  }
}

// OpenRouter API call (free models available)
async function callOpenRouterAPI(prompt) {
  try {
    // Check if we have a valid API key
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey || apiKey === 'sk-or-v1-dummy' || apiKey.length < 20) {
      throw new Error('OpenRouter API key not configured or invalid');
    }
    
    console.log(`OpenRouter API key length: ${apiKey.length}, starts with: ${apiKey.substring(0, 10)}...`);
    
    // Try multiple free models available on OpenRouter
    const freeModels = [
      'nousresearch/nous-capybara-7b:free',  // Free model explicitly marked
      'mistralai/mistral-7b-instruct:free',  // Free instruction model
      'huggingfaceh4/zephyr-7b-beta:free',   // Free beta model
      'openchat/openchat-7b:free',           // Free chat model
      'gryphe/mythomist-7b:free',            // Free creative model
      'undi95/toppy-m-7b:free'               // Free general model
    ];
    
    for (const model of freeModels) {
      try {
        console.log(`Trying OpenRouter model: ${model}`);
        
        const response = await axios.post(
          'https://openrouter.ai/api/v1/chat/completions',
          {
            model: model,
            messages: [
              { 
                role: 'system', 
                content: 'You are a helpful technical issue summarizer. Provide clear, structured summaries with Overview, Status, Work Done, and Next Steps sections.' 
              },
              { 
                role: 'user', 
                content: `Please analyze this Jira issue and provide a structured summary:\n\n${prompt.substring(0, 1500)}` 
              }
            ],
            max_tokens: 400,
            temperature: 0.7
          },
          {
            headers: {
              'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
              'Content-Type': 'application/json',
              'HTTP-Referer': 'http://localhost:3000',
              'X-Title': 'Jira Issue Summarizer'
            },
            timeout: 15000
          }
        );
        
        console.log(`OpenRouter model ${model} response:`, response.data);
        
        if (response.data && response.data.choices && response.data.choices[0]) {
          const content = response.data.choices[0].message.content;
          if (content && content.length > 50) {
            console.log(`✅ OpenRouter model ${model} succeeded`);
            return content;
          }
        }
        
        console.log(`Model ${model} didn't return sufficient content, trying next...`);
        continue;
        
      } catch (modelError) {
        console.log(`OpenRouter model ${model} failed:`, modelError.response?.data || modelError.message);
        continue;
      }
    }
    
    return null;
  } catch (error) {
    console.log('OpenRouter API full error:', error.response?.data || error.message);
    throw new Error(`OpenRouter API error: ${error.message}`);
  }
}

// Cohere API call (free tier)
async function callCohereAPI(prompt) {
  try {
    const response = await axios.post(
      'https://api.cohere.ai/v1/generate',
      {
        model: 'command-light',
        prompt: `Please provide a structured summary of this technical issue:\n\n${prompt.substring(0, 1800)}\n\nSummary:`,
        max_tokens: 400,
        temperature: 0.7,
        k: 0,
        stop_sequences: [],
        return_likelihoods: 'NONE'
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.COHERE_API_KEY || 'dummy'}`,
          'Content-Type': 'application/json'
        },
        timeout: 12000
      }
    );
    
    console.log('Cohere response:', response.data);
    
    if (response.data && response.data.generations && response.data.generations[0]) {
      return response.data.generations[0].text.trim();
    }
    return null;
  } catch (error) {
    console.log('Cohere API error details:', error.response?.data || error.message);
    throw new Error(`Cohere API error: ${error.message}`);
  }
}

// AI/ML API call (free alternative)
async function callAIMLAPI(prompt) {
  try {
    const response = await axios.post(
      'https://api.aimlapi.com/chat/completions',
      {
        model: 'gpt-3.5-turbo',
        messages: [
          { role: 'system', content: 'You are a helpful technical issue summarizer.' },
          { role: 'user', content: prompt.substring(0, 1500) }
        ],
        max_tokens: 400,
        temperature: 0.7
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.AIML_API_KEY || 'dummy'}`,
          'Content-Type': 'application/json'
        },
        timeout: 10000
      }
    );
    
    if (response.data && response.data.choices && response.data.choices[0]) {
      return response.data.choices[0].message.content;
    }
    return null;
  } catch (error) {
    console.log('AI/ML API error details:', error.response?.data || error.message);
    throw new Error(`AI/ML API error: ${error.message}`);
  }
}

// Free AI Service (no API key required)
async function callFreeAIService(prompt) {
  try {
    // Try using a completely free service like Together AI or similar
    const response = await axios.post(
      'https://api.together.xyz/inference',
      {
        model: 'togethercomputer/llama-2-7b-chat',
        prompt: `[INST] You are a technical issue summarizer. Please analyze this Jira issue and provide a clear summary with sections for Overview, Status, Work Done, and Next Steps:\n\n${prompt.substring(0, 1500)} [/INST]`,
        max_tokens: 400,
        temperature: 0.7,
        stop: ['[INST]', '[/INST]']
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.TOGETHER_API_KEY || ''}`,
          'Content-Type': 'application/json'
        },
        timeout: 15000
      }
    );
    
    if (response.data && response.data.output && response.data.output.choices) {
      return response.data.output.choices[0].text.trim();
    }
    return null;
  } catch (error) {
    console.log('Free AI Service error:', error.response?.data || error.message);
    
    // If Together AI fails, try a simple local processing approach
    return generateSimpleAISummary(prompt);
  }
}

// Simple AI-like processing when all APIs fail
function generateSimpleAISummary(prompt) {
  try {
    // Extract key information using simple text processing
    const lines = prompt.split('\n');
    let summary = 'AI Summary (Local Processing):\n\n';
    
    // Find issue details
    const keyMatch = prompt.match(/Key:\s*([^\n]+)/);
    const summaryMatch = prompt.match(/Summary:\s*([^\n]+)/);
    const statusMatch = prompt.match(/Status:\s*([^\n]+)/);
    
    if (keyMatch) summary += `**Issue**: ${keyMatch[1]}\n`;
    if (summaryMatch) summary += `**Summary**: ${summaryMatch[1]}\n`;
    if (statusMatch) summary += `**Status**: ${statusMatch[1]}\n\n`;
    
    // Add basic analysis
    if (prompt.toLowerCase().includes('pending mobitv update')) {
      summary += `**Overview**: This issue is waiting for MobiTV team action. Development work appears to be completed and the issue is in handoff phase.\n\n`;
      summary += `**Next Steps**: MobiTV team needs to review, test, and provide feedback or approval for the proposed solution.\n\n`;
    } else if (prompt.toLowerCase().includes('resolved') || prompt.toLowerCase().includes('closed')) {
      summary += `**Overview**: This issue has been resolved. Review the resolution for learning and future reference.\n\n`;
    } else {
      summary += `**Overview**: This is an active technical issue requiring investigation and resolution.\n\n`;
      summary += `**Next Steps**: Continue troubleshooting and development work based on the issue description and comments.\n\n`;
    }
    
    // Add work analysis
    const workHistoryMatch = prompt.match(/Work History:\s*([^*]+)/s);
    if (workHistoryMatch && workHistoryMatch[1].trim().length > 20) {
      summary += `**Work Done**: Multiple team members have been working on this issue. Check the detailed work history for specific actions taken.\n\n`;
    }
    
    summary += `**Recommendation**: This summary was generated using local processing. For better AI analysis, consider adding API keys for Hugging Face, Cohere, or other AI services.`;
    
    return summary;
  } catch (error) {
    return 'Unable to generate summary. Please check the issue details manually.';
  }
}

// Function to parse AI response into structured format
function parseAIResponse(aiResponse, issue, context) {
  const sections = {
    overview: '',
    currentStatus: '',
    workDone: '',
    nextSteps: '',
    recommendation: ''
  };
  
  try {
    // Try to extract structured sections from AI response
    const lines = aiResponse.split('\n').filter(line => line.trim());
    let currentSection = 'overview';
    
    for (const line of lines) {
      const lowerLine = line.toLowerCase();
      
      if (lowerLine.includes('overview') || lowerLine.includes('description')) {
        currentSection = 'overview';
        continue;
      } else if (lowerLine.includes('current status') || lowerLine.includes('status')) {
        currentSection = 'currentStatus';
        continue;
      } else if (lowerLine.includes('work done') || lowerLine.includes('actions taken')) {
        currentSection = 'workDone';
        continue;
      } else if (lowerLine.includes('next steps') || lowerLine.includes('next action')) {
        currentSection = 'nextSteps';
        continue;
      } else if (lowerLine.includes('recommendation') || lowerLine.includes('suggest')) {
        currentSection = 'recommendation';
        continue;
      }
      
      if (line.trim() && !line.match(/^\d+\.|\*\*/) && !line.includes(':')) {
        sections[currentSection] += (sections[currentSection] ? ' ' : '') + line.trim();
      }
    }
    
    // If parsing failed, use the entire response as overview
    if (!sections.overview && !sections.currentStatus) {
      sections.overview = aiResponse.substring(0, 500);
    }
    
  } catch (error) {
    console.error('Error parsing AI response:', error);
    sections.overview = aiResponse.substring(0, 500);
  }
  
  return sections;
}

// Function to create rule-based summary as fallback
function createRuleBasedSummary(issue, context) {
  const summary = {
    overview: '',
    currentStatus: '',
    workDone: '',
    nextSteps: '',
    recommendation: '',
    aiProvider: 'Rule-based (AI fallback)',
    error: null
  };
  
  // Generate overview
  summary.overview = `Issue ${issue.key}: ${issue.summary || 'No summary available'}. ${issue.description ? issue.description.substring(0, 200) + '...' : 'No detailed description provided.'}`;
  
  // Current status analysis
  if (issue.status === 'Pending MobiTV Update') {
    summary.currentStatus = 'This issue is currently waiting for action from the MobiTV team. The development team has completed their part and is awaiting response or update from MobiTV.';
    summary.nextSteps = 'MobiTV team needs to review the issue and provide their input, testing results, or proceed with their part of the implementation.';
    summary.recommendation = 'Follow up with MobiTV team to understand timeline and any blocking factors. Consider setting up a meeting if the issue has been pending for more than 3 business days.';
  } else if (['Resolved', 'Closed', 'Done'].includes(issue.status)) {
    summary.currentStatus = `This issue has been resolved with status: ${issue.status}.`;
    summary.nextSteps = 'No further action required unless new issues arise.';
    summary.recommendation = 'Monitor for any related issues and ensure the solution is working as expected in production.';
  } else {
    summary.currentStatus = `Issue is currently in ${issue.status} status and appears to be under active development or investigation.`;
    summary.nextSteps = 'Continue with current development/investigation activities. Review recent comments for specific action items.';
    summary.recommendation = 'Ensure clear communication between team members and document any blocking factors.';
  }
  
  // Work done analysis
  if (context.actionsTaken.length > 0) {
    const recentActions = context.actionsTaken.filter(action => action.isRecent);
    if (recentActions.length > 0) {
      summary.workDone = `Recent activity includes: ${recentActions.map(action => `${action.author} worked on this on ${new Date(action.date).toLocaleDateString()}`).join(', ')}. `;
    }
    summary.workDone += `Total of ${context.actionsTaken.length} comments/updates have been made on this issue.`;
  } else {
    summary.workDone = 'No detailed work history available in comments.';
  }
  
  // Add similar issues context
  if (context.similarResolvedIssues.length > 0) {
    summary.recommendation += ` Similar issues have been resolved recently: ${context.similarResolvedIssues.map(similar => similar.key).join(', ')}. Consider reviewing their solutions for guidance.`;
  }
  
  return summary;
}

// API endpoint to get Jira ticket
app.get('/api/ticket/:issueKey', async (req, res) => {
  const { issueKey } = req.params;
  
  console.log(`Fetching ticket: ${issueKey}`);
  
  try {
    const response = await fetch(`${JIRA_DOMAIN}/rest/api/2/issue/${issueKey}`, {
      method: "GET",
      headers: {
        "Authorization": "Bearer " + PAT_TOKEN,
        "Accept": "application/json"
      }
    });

    if (!response.ok) {
      console.error("Error fetching Jira issue:", response.status);
      const errorText = await response.text();
      
      return res.status(response.status).json({
        error: true,
        status: response.status,
        message: errorText.substring(0, 500)
      });
    }

    const data = await response.json();
    
    // Return the raw data for debugging
    res.json({
      success: true,
      rawData: data,
      processed: processTicketData(data)
    });

  } catch (error) {
    console.error("Network error:", error.message);
    res.status(500).json({
      error: true,
      message: error.message
    });
  }
});

// Function to group tickets by 'Escalated to' field or assignee
function groupTicketsByEscalatedTo(issues) {
  const groups = {};
  
  issues.forEach(issue => {
    const fields = issue.fields;
    let teamName = 'Unassigned';
    
    // Log all fields for debugging
    console.log(`\n=== Ticket ${issue.key} ===`);
    console.log('Status:', fields.status ? fields.status.name : 'N/A');
    console.log('Assignee:', fields.assignee ? fields.assignee.displayName : 'Unassigned');
    console.log('Custom fields:', Object.keys(fields).filter(key => key.includes('custom')).map(key => ({
      field: key,
      value: fields[key]
    })));
    
    // First, check assignee
    if (fields.assignee && fields.assignee.displayName) {
      teamName = fields.assignee.displayName;
    }
    
    // Then check for 'Escalated to' in custom fields
    const customFields = Object.keys(fields).filter(key => key.includes('custom'));
    console.log('Custom fields to check for team:', customFields);
    
    for (const fieldName of customFields) {
      const fieldValue = fields[fieldName];
      if (fieldValue) {
        // Log each custom field for debugging
        console.log(`Custom field ${fieldName}:`, fieldValue);
        
        if (typeof fieldValue === 'string' && fieldValue.trim()) {
          teamName = fieldValue;
          console.log(`Found team in ${fieldName}: ${teamName}`);
          break;
        } else if (fieldValue && fieldValue.displayName) {
          teamName = fieldValue.displayName;
          console.log(`Found team in ${fieldName}.displayName: ${teamName}`);
          break;
        } else if (fieldValue && fieldValue.name) {
          teamName = fieldValue.name;
          console.log(`Found team in ${fieldName}.name: ${teamName}`);
          break;
        } else if (fieldValue && fieldValue.value) {
          teamName = fieldValue.value;
          console.log(`Found team in ${fieldName}.value: ${teamName}`);
          break;
        } else if (Array.isArray(fieldValue) && fieldValue.length > 0) {
          teamName = fieldValue.map(item => item.name || item.displayName || item.value || item).join(', ');
          console.log(`Found team in ${fieldName} array: ${teamName}`);
          break;
        }
      }
    }
    
    // Also check components
    if (fields.components && fields.components.length > 0) {
      const componentNames = fields.components.map(comp => comp.name).join(', ');
      if (componentNames) {
        teamName = componentNames;
        console.log(`Found team in components: ${teamName}`);
      }
    }
    
    console.log(`Final team assignment: ${teamName}`);
    
    if (!groups[teamName]) {
      groups[teamName] = [];
    }
    
    groups[teamName].push({
      key: issue.key,
      summary: fields.summary || 'No summary',
      created: fields.created,
      status: fields.status ? fields.status.name : 'Unknown',
      assignee: fields.assignee ? fields.assignee.displayName : 'Unassigned',
      teamName: teamName
    });
  });
  
  console.log('\n=== Final Groups ===');
  Object.keys(groups).forEach(team => {
    console.log(`${team}: ${groups[team].length} tickets`);
  });
  
  return groups;
}

// Function to process ticket data
function processTicketData(data) {
  return {
    key: data.key,
    summary: data.fields && data.fields.summary,
    description: extractDescription(data.fields),
    status: data.fields && data.fields.status ? data.fields.status.name : "",
    reporter: data.fields && data.fields.reporter ? data.fields.reporter.displayName : "",
    assignee: data.fields && data.fields.assignee ? data.fields.assignee.displayName : "Unassigned",
    comments: extractComments(data.fields)
  };
}

// Function to extract description with better debugging
function extractDescription(fields) {
  if (!fields || !fields.description) {
    return "No description available";
  }
  
  console.log("Description object:", JSON.stringify(fields.description, null, 2));
  
  // Handle different description formats
  if (typeof fields.description === 'string') {
    return fields.description;
  }
  
  if (fields.description.content) {
    return fields.description.content
      .map(function (c) {
        return (c.content || []).map(function (cc) {
          return cc.text || cc.type || '';
        }).join(" ");
      })
      .join("\n");
  }
  
  return JSON.stringify(fields.description);
}

// Function to extract comments
function extractComments(fields) {
  if (!fields || !fields.comment || !fields.comment.comments) {
    return [];
  }
  
  return fields.comment.comments.map(function (c) {
    return {
      author: c.author ? c.author.displayName : "",
      body: extractCommentBody(c.body),
      created: c.created
    };
  });
}

// Function to extract comment body
function extractCommentBody(body) {
  if (!body) return "No comment text";
  
  if (typeof body === 'string') {
    return body;
  }
  
  // Log the body structure for debugging
  console.log("Comment body structure:", JSON.stringify(body, null, 2));
  
  if (body.content) {
    return body.content.map(function (b) {
      if (b.type === 'paragraph' && b.content) {
        return b.content.map(function (bb) {
          return bb.text || bb.type || '';
        }).join(" ");
      }
      return b.text || '';
    }).join("\n");
  }
  
  // If it's a different format, try to extract text
  if (body.text) {
    return body.text;
  }
  
  return "Unable to parse comment body";
}

// Serve the HTML page
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Helper function to extract keywords from summary and description
function extractKeywords(summary, description) {
  const text = (summary + ' ' + description).toLowerCase();
  
  // Remove common stop words
  const stopWords = ['the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'is', 'are', 'was', 'were', 'be', 'been', 'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might', 'must', 'can', 'cannot', 'this', 'that', 'these', 'those', 'i', 'you', 'he', 'she', 'it', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my', 'your', 'his', 'her', 'its', 'our', 'their'];
  
  // Extract words (2+ characters, alphanumeric + some special chars)
  const words = text.match(/\b[a-z0-9_-]{2,}\b/g) || [];
  
  // Filter out stop words and get unique keywords
  const keywords = [...new Set(words.filter(word => !stopWords.includes(word)))]
    .filter(word => word.length >= 3) // Only keep words with 3+ characters
    .slice(0, 10); // Limit to top 10 keywords
  
  // Also extract meaningful phrases (2-4 words)
  const phrases = [];
  const sentenceWords = text.match(/\b[a-z0-9_-]+\b/g) || [];
  
  for (let i = 0; i < sentenceWords.length - 1; i++) {
    const phrase2 = sentenceWords.slice(i, i + 2).join(' ');
    const phrase3 = sentenceWords.slice(i, i + 3).join(' ');
    
    // Add 2-word phrases that don't start/end with stop words
    if (phrase2.length >= 6 && !stopWords.includes(sentenceWords[i]) && !stopWords.includes(sentenceWords[i + 1])) {
      phrases.push(phrase2);
    }
    
    // Add 3-word phrases for more specific matching
    if (i < sentenceWords.length - 2 && phrase3.length >= 10 && !stopWords.includes(sentenceWords[i]) && !stopWords.includes(sentenceWords[i + 2])) {
      phrases.push(phrase3);
    }
  }
  
  // Combine keywords and unique phrases, prioritize longer phrases
  return [...new Set([...phrases.slice(0, 5), ...keywords])];
}

// Helper function to calculate similarity between issues
function calculateSimilarity(originalSummary, originalDescription, issues, searchKeywords) {
  const originalText = (originalSummary + ' ' + originalDescription).toLowerCase();
  
  return issues.map(issue => {
    const issueSummary = issue.fields.summary || '';
    const issueDescription = extractDescription(issue.fields) || '';
    const issueText = (issueSummary + ' ' + issueDescription).toLowerCase();
    
    let score = 0;
    let matchingKeywords = [];
    
    // Check for keyword matches
    searchKeywords.forEach(keyword => {
      const keywordRegex = new RegExp('\\b' + keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'gi');
      const summaryMatches = (issueSummary.match(keywordRegex) || []).length;
      const descriptionMatches = (issueDescription.match(keywordRegex) || []).length;
      
      if (summaryMatches > 0 || descriptionMatches > 0) {
        matchingKeywords.push(keyword);
        // Weight summary matches higher than description matches
        score += (summaryMatches * 3) + (descriptionMatches * 1);
        
        // Bonus for phrase matches (keywords with spaces)
        if (keyword.includes(' ')) {
          score += 2;
        }
      }
    });
    
    // Calculate simple text similarity using common words
    const originalWords = new Set(originalText.match(/\b[a-z0-9_-]{3,}\b/g) || []);
    const issueWords = new Set(issueText.match(/\b[a-z0-9_-]{3,}\b/g) || []);
    const commonWords = [...originalWords].filter(word => issueWords.has(word));
    const textSimilarity = commonWords.length / Math.max(originalWords.size, issueWords.size);
    
    // Combine keyword score and text similarity
    const finalScore = (score * 0.7) + (textSimilarity * 0.3);
    
    return {
      key: issue.key,
      summary: issueSummary,
      description: issueDescription,
      similarityScore: Math.round(finalScore * 100) / 100,
      matchingKeywords: matchingKeywords,
      status: issue.fields.status ? issue.fields.status.name : 'Unknown'
    };
  }).sort((a, b) => b.similarityScore - a.similarityScore);
}

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Jira Debug Server running at http://localhost:${PORT}`);
  console.log(`📊 Open your browser and navigate to http://localhost:${PORT}`);
  console.log(`🔍 Use browser DevTools to debug the API responses`);
});