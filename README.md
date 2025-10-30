# Discord Role Manager Bot

This Discord bot manages roles and automatically kicks members after 30 days of joining a specific channel.

## Features

- Tracks member join dates
- Automatically kicks members after 30 days
- Works with specific channels
- Handles role management

## Setup

1. Install dependencies:
```bash
npm install
```

2. Configure the bot:
   - Create a Discord application and bot at https://discord.com/developers/applications
   - Copy your bot token
   - Edit the `.env` file and add your bot token and channel ID:
     ```
     DISCORD_TOKEN=your_bot_token_here
     CHANNEL_ID=your_channel_id_here
     ```

3. Run the bot:
```bash
npm start
```

## Required Permissions

The bot needs the following permissions:
- View Channels
- Kick Members
- Manage Roles
- Read Message History

## Important Notes

- Make sure to give the bot sufficient permissions in your Discord server
- The bot must have a role higher than the roles it's managing
- Members with higher roles than the bot cannot be kicked automatically
- The tracker is persisted to disk in `data/members.json`.
  - The file is created automatically when the bot saves data.
  - On startup the bot loads persisted timestamps and merges them with current guild members (persisted values are preserved).
  - New joins and `!addtest` injections are saved automatically.
  - WARNING: Kicks are real. Use test accounts or `!addtest` with care.