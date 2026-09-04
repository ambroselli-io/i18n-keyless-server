require('dotenv').config();

// path: .ecosystem.config.js"
module.exports = {
  apps: [
    {
      name: 'i18n-keyless-api-express',
      script: 'npm',
      args: 'run start-pm2',
      // script: 'bun',
      // interpreter: 'bun',
      time: true,
      env: {
        PORT: 1800,
        NODE_ENV: 'production',
        SENTRY_KEY: process.env.SENTRY_KEY,
        CORS_ORIGINS: process.env.CORS_ORIGINS,
        ENVIRONMENT: process.env.ENVIRONMENT,
        DATABASE_URL: process.env.DATABASE_URL,
        POSTGRES_URL: process.env.POSTGRES_URL,
        APP_URL: process.env.APP_URL,
        API_URL: process.env.API_URL,
        LICENSE_KEY: process.env.LICENSE_KEY,
        DASHBOARD_DIST: process.env.DASHBOARD_DIST,
        AI_PROVIDER: process.env.AI_PROVIDER,
        AI_MODEL: process.env.AI_MODEL,
        AI_API_KEY: process.env.AI_API_KEY,
        AI_BASE_URL: process.env.AI_BASE_URL,
        MISTRAL_API_KEY: process.env.MISTRAL_API_KEY,
        SECRET: process.env.SECRET,
      },
    },
  ],
};
