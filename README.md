# Jira Bot

A Node.js application to interact with Jira API, fetch ticket information, and display recent tickets organized by teams.

## Features

- Fetch individual Jira tickets with detailed information
- Display recent tickets from the past 2 days
- Filter tickets by status ("Pending MobiTV Update")
- Organize tickets by teams/assignees
- Web interface for easy debugging and viewing
- Comments and description parsing

## Prerequisites

- Node.js (version 14 or higher)
- Access to a Jira instance
- Personal Access Token (PAT) for Jira API authentication

## Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/Aryan2727-debug/Jira-Bot.git
   cd Jira-Bot
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Create environment file:**
   ```bash
   cp .env.example .env
   ```

4. **Configure your environment variables in `.env`:**
   ```
   JIRA_DOMAIN=https://your-jira-domain.com
   PAT_TOKEN=your_personal_access_token_here
   JIRA_USERNAME=your.email@company.com
   PORT=3000
   ```

## Getting a Personal Access Token

1. Log into your Jira instance
2. Go to your Profile → Security (or Personal Access Tokens)
3. Create a new token with appropriate permissions
4. Copy the token and add it to your `.env` file

## Usage

### Command Line Interface

Run the standalone script to fetch a single ticket:

```bash
node index.js
```

### Web Interface

Start the web server for interactive debugging:

```bash
node server.js
```

Then open your browser to `http://localhost:3000`

**Features:**
- **Single Ticket View**: Enter any issue key to view detailed information
- **Recent Tickets**: View all tickets from the past 2 days organized by teams
- **Comments Tab**: View all ticket comments with timestamps
- **Raw JSON**: Debug API responses
- **Browser DevTools**: Use F12 to inspect network requests and responses

## File Structure

```
├── index.js              # Standalone ticket fetcher
├── server.js             # Express web server
├── public/
│   └── index.html        # Web interface
├── package.json          # Dependencies and scripts
├── .env                  # Environment variables (not in git)
├── .env.example          # Example environment file
├── .gitignore            # Git ignore rules
└── README.md             # This file
```

## Configuration

The application uses environment variables for configuration:

- `JIRA_DOMAIN`: Your Jira instance URL
- `PAT_TOKEN`: Personal Access Token for authentication
- `JIRA_USERNAME`: Your Jira username/email
- `PORT`: Port for the web server (default: 3000)

## Security

- Never commit your `.env` file to version control
- The `.env` file is included in `.gitignore` for security
- Use Personal Access Tokens instead of passwords
- Tokens have limited scope and can be revoked if needed

## Troubleshooting

1. **Authentication Errors**: Ensure your PAT token is valid and has proper permissions
2. **Network Errors**: Check if you can access your Jira domain from your network
3. **Field Not Found**: Check server console logs to identify custom field names
4. **MFA Issues**: Use Personal Access Tokens to bypass multi-factor authentication

## Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Ensure environment variables are not committed
5. Submit a pull request

## License

This project is for internal use. Please ensure compliance with your organization's policies regarding API access and data handling.