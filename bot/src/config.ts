import dotenv from 'dotenv';

// Loads variables from bot/.env into process.env (quiet: no startup log line)
dotenv.config({ quiet: true });

function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing environment variable: ${name} (check bot/.env)`);
  }
  return value.trim();
}

function optional(name: string, fallback: string): string {
  return (process.env[name] ?? '').trim() || fallback;
}

export const config = {
  // Remove trailing slashes so we can safely append paths
  mattermostUrl: required('MATTERMOST_URL').replace(/\/+$/, ''),
  botToken: required('MATTERMOST_BOT_TOKEN'),
  // Optional: where the SQLite file lives
  databasePath: optional('DATABASE_PATH', './data/app.db'),
  // Optional: which models file to use (models, prices, limits; no secrets)
  modelsConfigPath: optional('MODELS_CONFIG', './models.json'),
};
