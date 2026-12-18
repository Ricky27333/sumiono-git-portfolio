import mongoose from "mongoose";
import { createApp } from "./app.js";
import { seedDatabase } from "./seed.js";

const PORT = Number(process.env.PORT || 5000);
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/github_dev_portfolio";

async function start() {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 3000 });
    await seedDatabase();
    console.log("Connected to MongoDB and seeded portfolio catalog.");
  } catch (err) {
    console.warn(
      `MongoDB unavailable (${err.message}). Starting with in-memory catalog fallback.`
    );
  }

  const app = createApp();
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`GitHub Dev Profile MERN server listening on http://0.0.0.0:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start GitHub Dev Profile server:", err);
  process.exit(1);
});
