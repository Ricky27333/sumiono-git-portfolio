import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Award, Experience, Inquiry, Profile, Project, Skill, Starlist } from "./models.js";
import {
  AWARDS_SEED,
  EXPERIENCES_SEED,
  PROFILE_SEED,
  PROJECTS_SEED,
  SKILLS_SEED,
} from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLIENT_DIST = path.resolve(__dirname, "..", "client", "dist");

function createMemoryStore() {
  return {
    profile: { ...PROFILE_SEED },
    projects: PROJECTS_SEED.map((p) => ({ ...p, tech_stack: [...p.tech_stack], highlights: [...p.highlights] })),
    skills: SKILLS_SEED.map((s) => ({ ...s })),
    experiences: EXPERIENCES_SEED.map((e) => ({ ...e, highlights: [...e.highlights] })),
    awards: AWARDS_SEED.map((a) => ({ ...a })),
    starsBySession: new Map(),
    inquiries: [],
  };
}

export function createApp() {
  const app = express();
  app.use(cors());
  app.use(express.json());

  const mem = createMemoryStore();
  const useMongo = () => mongoose.connection.readyState === 1;

  app.get("/api/health", async (_req, res) => {
    try {
      const projectsLoaded = useMongo()
        ? await Project.countDocuments()
        : mem.projects.length;
      res.json({
        status: "ok",
        stack: "MERN",
        service: "github-dev-portfolio",
        database: useMongo() ? "mongodb" : "memory-fallback",
        projects_loaded: projectsLoaded,
      });
    } catch (err) {
      res.status(500).json({ status: "error", detail: err.message });
    }
  });

  app.get("/api/catalog", async (_req, res) => {
    try {
      if (!useMongo()) {
        return res.json({
          profile: mem.profile,
          projects: mem.projects,
          skills: mem.skills,
          experiences: mem.experiences,
          awards: mem.awards,
        });
      }

      const [profile, projects, skills, experiences, awards] = await Promise.all([
        Profile.findOne({ key: "primary" }).lean(),
        Project.find().sort({ sort_order: 1 }).lean(),
        Skill.find().sort({ sort_order: 1 }).lean(),
        Experience.find().sort({ sort_order: 1 }).lean(),
        Award.find().sort({ sort_order: 1 }).lean(),
      ]);

      if (!profile) {
        return res.status(500).json({ detail: "Portfolio profile not seeded." });
      }

      return res.json({ profile, projects, skills, experiences, awards });
    } catch (err) {
      return res.status(500).json({ detail: err.message });
    }
  });

  app.get("/api/projects/:slug", async (req, res) => {
    const project = useMongo()
      ? await Project.findOne({ slug: req.params.slug }).lean()
      : mem.projects.find((p) => p.slug === req.params.slug);
    if (!project) {
      return res.status(404).json({ detail: `Repository '${req.params.slug}' not found.` });
    }
    return res.json(project);
  });

  app.get("/api/stars/:sessionId", async (req, res) => {
    if (!useMongo()) {
      return res.json({
        session_id: req.params.sessionId,
        starred_slugs: mem.starsBySession.get(req.params.sessionId) || [],
      });
    }
    const doc = await Starlist.findOne({ session_id: req.params.sessionId }).lean();
    return res.json({
      session_id: req.params.sessionId,
      starred_slugs: doc ? doc.starred_slugs : [],
    });
  });

  app.post("/api/stars/toggle", async (req, res) => {
    const { session_id, slug } = req.body || {};
    if (!session_id || typeof session_id !== "string" || session_id.trim().length < 3) {
      return res.status(400).json({ detail: "Valid session_id is required." });
    }
    if (!slug || typeof slug !== "string") {
      return res.status(400).json({ detail: "Repository slug is required." });
    }

    const cleanSid = session_id.trim();

    if (!useMongo()) {
      const project = mem.projects.find((p) => p.slug === slug);
      if (!project) {
        return res.status(404).json({ detail: `Repository '${slug}' not found.` });
      }
      const list = mem.starsBySession.get(cleanSid) || [];
      const idx = list.indexOf(slug);
      let starred = false;
      if (idx === -1) {
        list.push(slug);
        project.stars_count += 1;
        starred = true;
      } else {
        list.splice(idx, 1);
        project.stars_count = Math.max(0, project.stars_count - 1);
        starred = false;
      }
      mem.starsBySession.set(cleanSid, list);
      return res.json({
        session_id: cleanSid,
        slug,
        starred,
        stars_count: project.stars_count,
        starred_slugs: list,
      });
    }

    const project = await Project.findOne({ slug });
    if (!project) {
      return res.status(404).json({ detail: `Repository '${slug}' not found.` });
    }

    let doc = await Starlist.findOne({ session_id: cleanSid });
    if (!doc) {
      doc = new Starlist({ session_id: cleanSid, starred_slugs: [] });
    }

    const idx = doc.starred_slugs.indexOf(slug);
    let starred = false;
    if (idx === -1) {
      doc.starred_slugs.push(slug);
      project.stars_count += 1;
      starred = true;
    } else {
      doc.starred_slugs.splice(idx, 1);
      project.stars_count = Math.max(0, project.stars_count - 1);
      starred = false;
    }

    await Promise.all([doc.save(), project.save()]);
    return res.json({
      session_id: doc.session_id,
      slug,
      starred,
      stars_count: project.stars_count,
      starred_slugs: doc.starred_slugs,
    });
  });

  app.get("/api/inquiries", async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 12);
    const limit = Math.max(1, Math.min(Number.isFinite(rawLimit) ? rawLimit : 12, 50));

    if (!useMongo()) {
      return res.json(
        mem.inquiries.slice(0, limit).map(({ sender_email: _hidden, ...rest }) => rest)
      );
    }

    const items = await Inquiry.find()
      .sort({ _id: -1 })
      .limit(limit)
      .select("sender_name role_context subject body starred_repos createdAt")
      .lean();
    return res.json(items);
  });

  app.post("/api/inquiries", async (req, res) => {
    const {
      sender_name,
      sender_email,
      role_context = "Recruiter",
      subject,
      body,
      starred_repos = [],
    } = req.body || {};

    const cleanName = typeof sender_name === "string" ? sender_name.trim() : "";
    const cleanEmail = typeof sender_email === "string" ? sender_email.trim() : "";
    const cleanSubject = typeof subject === "string" ? subject.trim() : "";
    const cleanBody = typeof body === "string" ? body.trim() : "";
    const cleanRole =
      typeof role_context === "string" && role_context.trim() ? role_context.trim() : "Recruiter";

    if (cleanName.length < 2) {
      return res.status(422).json({ detail: "Please enter your name (at least 2 characters)." });
    }
    if (!cleanEmail.includes("@") || !cleanEmail.split("@")[1]?.includes(".")) {
      return res.status(422).json({ detail: "Please provide a valid email address." });
    }
    if (cleanSubject.length < 2) {
      return res.status(422).json({ detail: "Please enter an inquiry title." });
    }
    if (cleanBody.length < 5) {
      return res.status(422).json({ detail: "Message must be at least 5 characters." });
    }

    if (!useMongo()) {
      const entry = {
        _id: String(Date.now()),
        sender_name: cleanName,
        sender_email: cleanEmail,
        role_context: cleanRole,
        subject: cleanSubject,
        body: cleanBody,
        starred_repos: Array.isArray(starred_repos) ? starred_repos.map(String) : [],
        createdAt: new Date().toISOString(),
      };
      mem.inquiries.unshift(entry);
      return res.status(201).json({
        id: entry._id,
        sender_name: entry.sender_name,
        role_context: entry.role_context,
        subject: entry.subject,
        body: entry.body,
        starred_repos: entry.starred_repos,
        createdAt: entry.createdAt,
      });
    }

    const inquiry = await Inquiry.create({
      sender_name: cleanName,
      sender_email: cleanEmail,
      role_context: cleanRole,
      subject: cleanSubject,
      body: cleanBody,
      starred_repos: Array.isArray(starred_repos) ? starred_repos.map(String) : [],
    });

    return res.status(201).json({
      id: inquiry._id,
      sender_name: inquiry.sender_name,
      role_context: inquiry.role_context,
      subject: inquiry.subject,
      body: inquiry.body,
      starred_repos: inquiry.starred_repos,
      createdAt: inquiry.createdAt,
    });
  });

  if (fs.existsSync(CLIENT_DIST)) {
    app.use(express.static(CLIENT_DIST));
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.sendFile(path.join(CLIENT_DIST, "index.html"));
    });
  }

  return app;
}
