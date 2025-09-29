const express = require('express');
const fetch = require('node-fetch');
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