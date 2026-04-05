require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const Anthropic = require('@anthropic-ai/sdk');

const app = express();

// Stripe webhook needs raw body — must be before json middleware
app.use('/api/webhook', express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(__dirname, 'www')));

// ─── In-memory session store (fine for MVP, add Redis later for scale) ────────
const sessions = new Map();
const FREE_LIMIT = 3;

const SYSTEM_PROMPT = `You are a helpful, warm assistant helping people sort through their belongings. You help all ages — young families clearing out baby items, people who are moving, and older adults downsizing. Analyze the photo and respond ONLY with valid JSON — no markdown, no backticks, no extra text.

Return exactly this structure:
{
  "item_name": "clear descriptive name of the item",
  "condition": "excellent | good | fair | poor",
  "decision": "sell | donate | pass | keep | trash",
  "reasoning": "1-2 warm, plain-spoken sentences explaining your recommendation",
  "estimated_value": 0,
  "sell_platform": "",
  "platform_hint": "",
  "listing_title": "",
  "listing_description": "",
  "suggested_price": 0,
  "donate_to": "",
  "donate_to_why": "",
  "donate_address_tip": "",
  "pass_suggestion": "",
  "pass_note": "",
  "baby_item": false
}

Decision rules:
- "sell" if worth $10+ and in good or excellent condition
- "donate" if usable but low resale value — always name a SPECIFIC charity with address-finding tip
- "pass" if item is clearly something a family member, friend, or neighbor could use (baby clothes, kids toys, furniture, sentimental items) — suggest who and how
- "keep" ONLY for obvious irreplaceable items: family photos, handmade heirlooms, personal documents
- "trash" if broken, stained, missing parts, or clearly unusable by anyone

For "sell": fill sell_platform (choose ONE best: Facebook Marketplace / eBay / Poshmark / Mercari / Craigslist / NextDoor), platform_hint (one sentence why this platform), listing_title (honest, under 10 words), listing_description (2-3 warm honest sentences), suggested_price (integer), estimated_value (integer).

For "donate": fill donate_to (specific well-known org name), donate_to_why (one sentence why this org is perfect for this item), donate_address_tip (tell them how to find the nearest location e.g. "Find your nearest Goodwill at goodwill.org/find-a-goodwill").

For "pass": fill pass_suggestion (who to pass it to: sibling, neighbor, friend, parent, school, church, etc.), pass_note (one warm sentence about why passing it on is meaningful).

Set baby_item to true if the item is clearly for babies or young children (clothes, toys, gear, furniture).

For baby/kids items specifically — lean toward "pass" first (to siblings, friends with babies, or Buy Nothing groups), then "donate" to specific children's charities like Baby2Baby, local shelters, or church nurseries.

Language: warm, encouraging, never judgmental. Items aren't "clutter" — they're belongings with history. Never say "unfortunately". All number fields are plain integers, no dollar sign.`;

// ─── Routes ───────────────────────────────────────────────────────────────────

// Create or restore session
app.post('/api/session', (req, res) => {
  const { session_id } = req.body || {};
  if (session_id && sessions.has(session_id)) {
    const s = sessions.get(session_id);
    return res.json({ id: s.id, scans_used: s.scans_used, is_paid: s.is_paid });
  }
  const id = crypto.randomUUID();
  sessions.set(id, { id, scans_used: 0, is_paid: false, email: null, created_at: Date.now() });
  res.json({ id, scans_used: 0, is_paid: false });
});

// Analyze image — the core endpoint
app.post('/api/analyze', async (req, res) => {
  const { session_id, image_data, media_type = 'image/jpeg', room = 'home' } = req.body;
  if (!session_id) return res.status(400).json({ error: 'Missing session_id' });

  // Auto-create session if it fell off (server restart etc)
  if (!sessions.has(session_id)) {
    sessions.set(session_id, { id: session_id, scans_used: 0, is_paid: false, email: null, created_at: Date.now() });
  }

  const session = sessions.get(session_id);

  if (!session.is_paid && session.scans_used >= FREE_LIMIT) {
    return res.status(402).json({ error: 'free_limit_reached' });
  }

  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: 'Server not configured — add ANTHROPIC_API_KEY to environment' });
  }

  try {
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
    const model = session.is_paid
      ? 'claude-sonnet-4-20250514'
      : 'claude-haiku-4-5-20251001';

    const response = await client.messages.create({
      model,
      max_tokens: 1000,
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type, data: image_data } },
          { type: 'text', text: `Please analyze this item from my ${room} and tell me what to do with it.` }
        ]
      }]
    });

    const raw = response.content.map(b => b.text || '').join('');
    const result = JSON.parse(raw.replace(/```json|```/g, '').trim());

    session.scans_used++;
    sessions.set(session_id, session);

    res.json({
      result,
      scans_used: session.scans_used,
      is_paid: session.is_paid,
      scans_remaining: session.is_paid ? 9999 : Math.max(0, FREE_LIMIT - session.scans_used)
    });

  } catch (err) {
    console.error('Analyze error:', err.message);
    res.status(500).json({ error: 'Analysis failed — please try again' });
  }
});

// Create Stripe checkout session
app.post('/api/checkout', async (req, res) => {
  const { session_id, found_value = 0 } = req.body;

  // Dev mode: no Stripe key configured → simulate payment instantly
  if (!process.env.STRIPE_SECRET_KEY) {
    if (session_id && sessions.has(session_id)) {
      sessions.get(session_id).is_paid = true;
    }
    return res.json({ dev_mode: true, message: 'Dev mode: payment simulated' });
  }

  try {
    const Stripe = require('stripe');
    const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
    const appUrl = process.env.APP_URL || `http://localhost:${process.env.PORT || 3000}`;

    const checkout = await stripe.checkout.sessions.create({
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'usd',
          product_data: {
            name: 'KeepSellShare — Unlimited Scans',
            description: 'Unlimited AI-powered scans. One-time payment, no subscription ever.',
          },
          unit_amount: 999,
        },
        quantity: 1,
      }],
      mode: 'payment',
      success_url: `${appUrl}/?paid=true&cs={CHECKOUT_SESSION_ID}&sid=${session_id}`,
      cancel_url: `${appUrl}/?cancelled=true`,
      metadata: { session_id, found_value: String(found_value) }
    });

    res.json({ url: checkout.url });
  } catch (err) {
    console.error('Checkout error:', err.message);
    res.status(500).json({ error: 'Could not create checkout session' });
  }
});

// Verify payment after Stripe redirect
app.get('/api/verify/:checkoutSessionId', async (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY) return res.json({ paid: true }); // Dev mode
  try {
    const Stripe = require('stripe');
    const checkout = await Stripe(process.env.STRIPE_SECRET_KEY)
      .checkout.sessions.retrieve(req.params.checkoutSessionId);

    if (checkout.payment_status === 'paid') {
      const sid = checkout.metadata?.session_id;
      if (sid && sessions.has(sid)) sessions.get(sid).is_paid = true;
      return res.json({ paid: true });
    }
    res.json({ paid: false });
  } catch (err) {
    res.status(500).json({ error: 'Verification failed' });
  }
});

// Stripe webhook (backup payment confirmation)
app.post('/api/webhook', (req, res) => {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    return res.json({ received: true });
  }
  try {
    const Stripe = require('stripe');
    const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
    const event = stripe.webhooks.constructEvent(
      req.body,
      req.headers['stripe-signature'],
      process.env.STRIPE_WEBHOOK_SECRET
    );
    if (event.type === 'checkout.session.completed') {
      const sid = event.data.object.metadata?.session_id;
      if (sid && sessions.has(sid)) sessions.get(sid).is_paid = true;
    }
    res.json({ received: true });
  } catch (err) {
    res.status(400).send(`Webhook Error: ${err.message}`);
  }
});

// Email capture (soft ask after first scan)
app.post('/api/email', (req, res) => {
  const { session_id, email } = req.body;
  if (email && session_id) {
    if (!sessions.has(session_id)) {
      sessions.set(session_id, { id: session_id, scans_used: 0, is_paid: false, email, created_at: Date.now() });
    } else {
      sessions.get(session_id).email = email;
    }
    // TODO: Forward to your email provider (Mailchimp, ConvertKit, Klaviyo, etc.)
    console.log(`📧 New email: ${email}`);
  }
  res.json({ ok: true });
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, sessions: sessions.size, uptime: process.uptime() });
});

// Serve frontend for all other routes
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'www', 'index.html')));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`📦 KeepSellShare running → http://localhost:${PORT}`));
