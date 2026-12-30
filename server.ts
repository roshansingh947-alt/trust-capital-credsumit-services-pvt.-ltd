import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import nodemailer from "nodemailer";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === "production";
const COMPANY_NAME = "Trust Capital Credsumit Services Pvt. Ltd.";
const DEFAULT_RECIPIENT = "rs2175956@gmail.com";

const ALLOWED_SERVICES = new Set([
  "Personal Loan",
  "Overdraft Facility",
  "Business Finance",
  "Documentation Support",
  "General Inquiry",
]);

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 6;
const requestBuckets = new Map<string, number[]>();

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const prev = requestBuckets.get(key) ?? [];
  const recent = prev.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    requestBuckets.set(key, recent);
    return true;
  }
  recent.push(now);
  requestBuckets.set(key, recent);
  return false;
}

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeIndianMobile(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits.slice(2);
  }
  return digits;
}

function formatINR(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number.isFinite(value) ? value : 0);
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getRecipientEmail(): string {
  const configured = sanitizeHeader(process.env.INQUIRY_TO_EMAIL ?? "");
  return configured && isValidEmail(configured) ? configured : DEFAULT_RECIPIENT;
}

function hasSmtpConfig(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

function buildEmailContent(payload: {
  name: string;
  mobile: string;
  email: string;
  service: string;
  amountFormatted: string;
  message: string;
}) {
  const subject = `New Inquiry: ${sanitizeHeader(payload.service)} - ${sanitizeHeader(payload.name)}`;
  const text = [
    `New Inquiry — ${COMPANY_NAME}`,
    "----------------------------------------",
    `Full Name: ${payload.name}`,
    `Mobile Number: ${payload.mobile}`,
    `Email Address: ${payload.email || "Not provided"}`,
    `Service Required: ${payload.service}`,
    `Required Amount: ${payload.amountFormatted}`,
    `Submitted At: ${new Date().toISOString()}`,
    "",
    "Message:",
    payload.message || "No additional message provided.",
  ].join("\n");

  const html = `
    <div style="font-family: Arial, sans-serif; color: #0f172a; line-height: 1.6; max-width: 560px;">
      <h2 style="color: #071029; margin-bottom: 8px;">New Inquiry — ${escapeHtml(COMPANY_NAME)}</h2>
      <p style="margin-top: 0; color: #475569;">A visitor submitted their details on the website:</p>
      <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
        <tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold;">Full Name</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(payload.name)}</td></tr>
        <tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold;">Mobile Number</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(payload.mobile)}</td></tr>
        <tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold;">Email Address</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(payload.email || "Not provided")}</td></tr>
        <tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold;">Service Required</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(payload.service)}</td></tr>
        <tr><td style="padding: 8px; border-bottom: 1px solid #e2e8f0; font-weight: bold;">Required Amount</td><td style="padding: 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(payload.amountFormatted)}</td></tr>
      </table>
      <p style="font-weight: bold; margin-bottom: 4px;">Message</p>
      <p style="margin-top: 0; white-space: pre-wrap; color: #334155;">${escapeHtml(payload.message || "No additional message provided.")}</p>
    </div>
  `.trim();

  return { subject, text, html };
}

async function sendViaSmtp(params: {
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
}) {
  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT) || 587;
  const user = process.env.SMTP_USER!.trim();
  const pass = process.env.SMTP_PASS!.trim();
  const from = sanitizeHeader(process.env.SMTP_FROM?.trim() || user);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  await transporter.sendMail({
    from,
    to: params.to,
    replyTo: params.replyTo,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });
}

async function sendViaResend(params: {
  to: string;
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
}) {
  const apiKey = process.env.RESEND_API_KEY!.trim();
  const from = sanitizeHeader(
    process.env.SMTP_FROM?.trim() || "onboarding@resend.dev"
  );

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [params.to],
      ...(params.replyTo ? { reply_to: params.replyTo } : {}),
      subject: params.subject,
      text: params.text,
      html: params.html,
    }),
  });

  if (!response.ok) {
    throw new Error(`Email provider responded with status ${response.status}`);
  }
}

async function startServer() {
  const app = express();
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "32kb" }));

  app.get("/api/health", (_req, res) => {
    const emailConfigured =
      hasSmtpConfig() || Boolean(process.env.RESEND_API_KEY?.trim());
    res.json({ ok: true, emailConfigured });
  });

  app.post("/api/inquiry", async (req, res) => {
    const clientIp = req.ip || "unknown";
    if (isRateLimited(clientIp)) {
      res.status(429).json({
        ok: false,
        message: "Too many inquiry requests. Please try again in a few minutes.",
      });
      return;
    }

    const body =
      req.body && typeof req.body === "object"
        ? (req.body as Record<string, unknown>)
        : {};

    const name = typeof body.name === "string" ? body.name.trim().slice(0, 120) : "";
    const rawPhone = typeof body.phone === "string" ? body.phone.trim().slice(0, 30) : "";
    const mobile = normalizeIndianMobile(rawPhone);
    const email = typeof body.email === "string" ? body.email.trim().slice(0, 160) : "";
    const service =
      typeof body.service === "string" ? body.service.trim() : "Personal Loan";
    const rawAmount = typeof body.amount === "string" ? body.amount.trim().slice(0, 40) : "";
    const message =
      typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
    const consent = body.consent === true;

    const errors: Record<string, string> = {};
    if (name.length < 2) {
      errors.name = "Please enter your full name.";
    }
    if (!/^[6-9]\d{9}$/.test(mobile)) {
      errors.phone = "Enter a valid 10-digit Indian mobile number.";
    }
    if (email && !isValidEmail(email)) {
      errors.email = "Please enter a valid email address.";
    }
    if (!ALLOWED_SERVICES.has(service)) {
      errors.service = "Please select a valid service.";
    }
    if (!consent) {
      errors.consent = "Please provide consent to be contacted about your inquiry.";
    }

    if (Object.keys(errors).length > 0) {
      res.status(400).json({
        ok: false,
        message: "Please check the highlighted fields and try again.",
        errors,
      });
      return;
    }

    const amountDigits = rawAmount.replace(/[^\d]/g, "");
    const amountNumber = amountDigits ? Math.min(1000000000, Number(amountDigits)) : 0;
    const amountFormatted =
      amountNumber > 0 ? formatINR(amountNumber) : "Not specified";

    const recipient = getRecipientEmail();
    const { subject, text, html } = buildEmailContent({
      name,
      mobile,
      email,
      service,
      amountFormatted,
      message,
    });
    const replyTo = email ? sanitizeHeader(email) : undefined;

    if (!hasSmtpConfig() && !process.env.RESEND_API_KEY?.trim()) {
      res.status(503).json({
        ok: false,
        configured: false,
        recipient,
        message:
          "Automated email delivery is not configured yet on the server. Add SMTP or Resend credentials in Secrets, or send directly via your email app below.",
      });
      return;
    }

    try {
      if (hasSmtpConfig()) {
        await sendViaSmtp({ to: recipient, replyTo, subject, text, html });
      } else {
        await sendViaResend({ to: recipient, replyTo, subject, text, html });
      }
      res.json({
        ok: true,
        message: "Your inquiry has been emailed successfully. Our team will reach out shortly.",
      });
    } catch (err) {
      console.error("Failed to send inquiry email:", err instanceof Error ? err.message : "unknown error");
      res.status(502).json({
        ok: false,
        configured: true,
        recipient,
        message:
          "We could not deliver your email right now. Please try again or use the direct email option below.",
      });
    }
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
