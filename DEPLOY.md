# Deploy Downsize Buddy in 10 Minutes

## What you need
- This project folder
- Your Anthropic API key (from console.anthropic.com)
- A free Railway account (railway.app)

---

## Step 1 — Push to GitHub (3 min)

1. Go to github.com → New repository → name it "downsize-buddy" → Create
2. Download GitHub Desktop from desktop.github.com
3. Open GitHub Desktop → Add Existing Repository → select this folder
4. Commit all files → Push to GitHub

---

## Step 2 — Deploy on Railway (3 min)

1. Go to railway.app → Login with GitHub
2. Click "New Project" → "Deploy from GitHub repo"
3. Select "downsize-buddy"
4. Railway detects Node.js automatically and deploys

---

## Step 3 — Add your API key (2 min)

1. In Railway, click your project → "Variables" tab
2. Add these variables:
   ```
   ANTHROPIC_API_KEY = sk-ant-api03-your-key-here
   APP_URL = https://your-app.railway.app
   ```
3. Railway auto-redeploys. Done!

---

## Step 4 — Test on your phone

1. Railway gives you a URL like: https://downsize-buddy-production.up.railway.app
2. Open it on your iPhone in Safari
3. It's fully working — no API key prompt, just scan!

---

## Step 5 — Add Stripe (when ready to charge)

1. Go to dashboard.stripe.com → create account
2. Get your Secret Key from Developers → API Keys
3. Add to Railway variables:
   ```
   STRIPE_SECRET_KEY = sk_live_xxxx
   ```
4. For webhooks (so payment confirms even if user closes browser):
   - Stripe Dashboard → Webhooks → Add endpoint
   - URL: https://your-app.railway.app/api/webhook
   - Events: checkout.session.completed
   - Copy the signing secret → add as STRIPE_WEBHOOK_SECRET in Railway

---

## Custom domain (optional, ~5 min)

1. Buy downsizebuddy.com on Namecheap (~$12)
2. In Railway: Settings → Domains → Add custom domain
3. Copy the CNAME record Railway gives you
4. Add it in Namecheap DNS settings
5. Update APP_URL variable to https://downsizebuddy.com

---

## That's it. You're live.

Railway free tier handles ~500 req/day. Upgrade to $5/mo plan when you start getting real traffic.
