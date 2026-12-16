// Loaded via `node --test --import` before any app module, so config/env.js
// (and its dotenv.config(), which never overrides already-set vars) sees
// these fixed test values instead of a developer's real .env. No test ever
// talks to a real database, Clerk, Cloudinary, HardBrain, Telegram or a
// monitored site.
const testEnv = {
  NODE_ENV: "test",
  MONGODB_URI: "mongodb://127.0.0.1:27017/test-not-used",
  CLERK_SECRET_KEY: "sk_test_not_used",
  CLERK_PUBLISHABLE_KEY: "pk_test_not_used",
  CLERK_WEBHOOK_SIGNING_SECRET: "whsec_not_used",
  CLOUDINARY_CLOUD_NAME: "not-used",
  CLOUDINARY_API_KEY: "not-used",
  CLOUDINARY_API_SECRET: "not-used",

  HB_API: "https://hardbrain.test/reseller/v1",
  HB_KEY: "test-hb-key",
  HB_SECRET: "test-hb-secret",
  HB_SVC_EGO: "svc-ego",
  HB_SVC_ALDEK: "svc-aldek",
  HB_SVC_KARIM: "svc-karim",
  HB_SVC_WAFACARD: "svc-wafacard",
  HB_SVC_DURJEWELS: "svc-durjewels",
  HB_SVC_JEEDA: "svc-jeeda",
  HB_SVC_DEEPCODE: "svc-deepcode",
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_CHAT_ID: "test-chat-id",
  // Tests drive the checker directly; nothing may start the real one.
  MONITORING_ENABLED: "false",
  CPU_LIMIT: "90",
  RAM_LIMIT: "90",
  DISK_LIMIT: "85",
};

Object.assign(process.env, testEnv);
