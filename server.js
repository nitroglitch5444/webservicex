const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');
const cors = require('cors');
const path = require('path');
const https = require('https');
const http = require('http');
const multer = require('multer');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);

// Multer Setup
const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, 'uploads/')
    },
    filename: function (req, file, cb) {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
        cb(null, file.fieldname + '-' + uniqueSuffix + path.extname(file.originalname))
    }
});
const upload = multer({ 
    storage: storage,
    limits: { fileSize: 5 * 1024 * 1024 }
});
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});
app.set('trust proxy', true); // Essential for getting IP on Render
app.set('etag', false); // Disable ETag to prevent caching issues with callbacks
app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// CONFIGURATION
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ? process.env.ADMIN_PASSWORD.trim() : "admin123"; 
const MONGODB_URI = process.env.MONGODB_URI;
const KEY_EXPIRY_HOURS = 24;
const SERVER_URL = "https://webservice-g7b9.onrender.com"; // Your Render URL for self-ping
const BLOCKING_TOKEN = "r12yuh8r83yui9or32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y89r2i3u98yrmuki3298ordm2fki3o983drm1k9o8iyrk398i10139r13rik980r3d18iyuh9ok31iy8o9uhwm3r91ikmj9rhkm13hr89hkm1r389i1r32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y89r2i3u98yrmuki3298ordm2fki3o983drm1k9o8iyrk398i10139r13rik980r3d18iyuh9ok31iy8o9uhwm3r91ikmj9rhkm13hr89hkm1r389i13r9iyri3u8r8ir32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y89rxxxxx";

// --- SELF PING (KEEP ALIVE) ---
const pingServer = () => {
    https.get(SERVER_URL, (res) => {
        res.on('data', () => {}); // Consume response data to free up memory
        res.on('end', () => {
            console.log(`[SELF-PING] Status: ${res.statusCode} at ${new Date().toISOString()}`);
        });
    }).on('error', (err) => {
        console.error(`[SELF-PING] Error: ${err.message}`);
    });
};

setInterval(pingServer, 3 * 60 * 1000); // Ping every 3 minutes
setTimeout(pingServer, 5000); // Initial ping after 5 seconds

// --- DATABASE SCHEMAS ---

// 1. SESSION: Handles the temporary UI flow (Steps, Tokens)
// UPDATED: Removed 'expires' so sessions last forever.
const SessionSchema = new mongoose.Schema({
    token: { type: String, unique: true, required: true },
    hwid: { type: String, required: true, index: true }, 
    robloxName: { type: String, default: "Unknown" },
    ip: { type: String, required: true },
    step: { type: Number, default: 0 },
    createdAt: { type: Date, default: Date.now } // No expiry
});
const SessionModel = mongoose.model('Session', SessionSchema);

// 2. ACTIVE KEY: Handles the actual Key validity (Independent of Session)
const ActiveKeySchema = new mongoose.Schema({
    hwid: { type: String, required: true, index: true },
    key: { type: String, required: true, unique: true },
    createdAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, required: true }
});
// Create a TTL index on expiresAt so MongoDB deletes the doc automatically when time is up
ActiveKeySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const ActiveKeyModel = mongoose.model('ActiveKey', ActiveKeySchema);

// 2.5 KEY HISTORY: Lightweight tracking for stats (1 day TTL to save space)
const KeyHistorySchema = new mongoose.Schema({
    hwid: { type: String, required: true, index: true },
    key: { type: String, required: true },
    createdAt: { type: Date, default: Date.now }
});
KeyHistorySchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 }); // 1 Day TTL
const KeyHistoryModel = mongoose.model('KeyHistory', KeyHistorySchema);

// 2.6 DAILY STATS: Aggregated counts per day (Takes ~1KB per month)
const DailyStatsSchema = new mongoose.Schema({
    date: { type: String, required: true, unique: true }, // Format: YYYY-MM-DD
    count: { type: Number, default: 0 }
});
const DailyStatsModel = mongoose.model('DailyStat', DailyStatsSchema);

// 2.7 USER STATS: Total keys generated per user (Minimal storage)
const UserStatsSchema = new mongoose.Schema({
    hwid: { type: String, required: true, unique: true },
    totalKeys: { type: Number, default: 0 }
});
const UserStatsModel = mongoose.model('UserStat', UserStatsSchema);

// 3. STEPS: Configuration for Linkvertise/Lootlabs
const StepSchema = new mongoose.Schema({
    order: { type: Number, required: true },
    label: { type: String, required: true },
    url: { type: String, required: true },
    destinationToken: { type: String, required: true },
});
const StepModel = mongoose.model('Step', StepSchema);

// 4. ADMIN KEYS: Permanent/Premium keys
const AdminKeySchema = new mongoose.Schema({
    key: { type: String, unique: true, required: true },
    note: String,
    boundHwid: { type: String, default: null },
    createdAt: { type: Date, default: Date.now }
});
const AdminKeyModel = mongoose.model('AdminKey', AdminKeySchema);

// 5. CHAT MESSAGES: Stores user-admin conversations
const ChatMessageSchema = new mongoose.Schema({
    hwid: { type: String, required: true, index: true },
    robloxName: { type: String, default: "Unknown" },
    sender: { type: String, enum: ['user', 'admin'], required: true },
    text: { type: String },
    type: { type: String, enum: ['text', 'image'], default: 'text' },
    imageUrl: { type: String },
    createdAt: { type: Date, default: Date.now }
});
const ChatMessageModel = mongoose.model('ChatMessage', ChatMessageSchema);

// 6. CHAT SESSIONS: Tracks unread messages and online status
const ChatSessionSchema = new mongoose.Schema({
    hwid: { type: String, required: true, unique: true },
    robloxName: { type: String, default: "Unknown" },
    unreadCount: { type: Number, default: 0 },
    lastSeen: { type: Date, default: Date.now },
    isOnline: { type: Boolean, default: false },
    isTyping: { type: Boolean, default: false },
    updatedAt: { type: Date, default: Date.now }
});
const ChatSessionModel = mongoose.model('ChatSession', ChatSessionSchema);

// --- SOCKET.IO LOGIC ---
const connectedUsers = new Map(); // hwid -> socket.id
let adminSocketId = null;

io.on('connection', (socket) => {
    socket.on('join', async ({ hwid, robloxName, isAdmin: isAdm }) => {
        if (isAdm) {
            adminSocketId = socket.id;
            io.emit('admin_status', { online: true });
        } else {
            connectedUsers.set(hwid, socket.id);
            await ChatSessionModel.findOneAndUpdate(
                { hwid },
                { isOnline: true, robloxName: robloxName || "Unknown", updatedAt: new Date() },
                { upsert: true }
            );
            io.emit('user_status', { hwid, online: true });
        }
    });

    socket.on('typing', async ({ hwid, isTyping, isAdmin: isAdm }) => {
        if (isAdm) {
            io.emit('admin_typing', { isTyping });
        } else {
            await ChatSessionModel.findOneAndUpdate({ hwid }, { isTyping });
            io.emit('user_typing', { hwid, isTyping });
        }
    });

    socket.on('disconnect', async () => {
        if (socket.id === adminSocketId) {
            adminSocketId = null;
            io.emit('admin_status', { online: false });
        } else {
            let disconnectedHwid = null;
            for (const [hwid, id] of connectedUsers.entries()) {
                if (id === socket.id) {
                    disconnectedHwid = hwid;
                    break;
                }
            }
            if (disconnectedHwid) {
                connectedUsers.delete(disconnectedHwid);
                await ChatSessionModel.findOneAndUpdate({ hwid: disconnectedHwid }, { isOnline: false, isTyping: false });
                io.emit('user_status', { hwid: disconnectedHwid, online: false });
            }
        }
    });
});

// --- SEED DEFAULT DATA ---
const seedDefaultSteps = async () => {
    try {
        const defaultSteps = [
            {
                order: 1,
                label: "LootLabs Verification",
                url: "https://loot-link.com/s?Skn3wjCU",
                destinationToken: "8n23rtq723tuku8ft898n23rtq723tuku8ft89ujift8uij8iuj2f8ujif29iicsa23rtq723tuku8ft89ujift8uij8iuj2f8ujif29iicsa32rtf23r1c12v45r11rr2rrrrrcrrrr1xafsfsazdfhnbnyjhjmtyujmtyrfge2da2131c12v45r11rr2rrrrrcrrrr1xafsfsazdfhnbnyjhjmtyujmtyrfg32rtf23r1c12v45r11rr2rrrrrcrrrr1xafsfsazdfhnbnyjhjmtyujmtyrfge2da2131c12v45r11rr2rrrrrcrrrr1xafsfsazdfhnbnyjhjmtyujmtyrfgrr1xafsfsazdfhnbnyjhjmtyujmtyrfgeqfg22rrrrrcrrrr1rr2rrrrrrrdaxafsfsazdfhnbnyjhjmtyujmtyrfgeqfg21512wrfddf21xxx"
            },
            {
                order: 2,
                label: "Linkvertise Verification",
                url: "https://direct-link.net/1462308/e9K7sPwnz8Ho",
                destinationToken: "r12yuh8r83yui9or32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y89r2i3u98yrmuki3298ordm2fki3o983drm1k9o8iyrk398i10139r13rik980r3d18iyuh9ok31iy8o9uhwm3r91ikmj9rhkm13hr89hkm1r389i1r32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y89r2i3u98yrmuki3298ordm2fki3o983drm1k9o8iyrk398i10139r13rik980r3d18iyuh9ok31iy8o9uhwm3r91ikmj9rhkm13hr89hkm1r389i13r9iyri3u8r8ir32yuh8r83yui9okhfeifijk8i9fokqjef8iujkoq28i9okf38i90oki9o8kfqe9iouljfij9o90poifq9iokpw9opfikq9iopfi03p9ikoi9ko2k8yui9rh3o2rk2imu3y09rxxxxx"
            }
        ];

        for (const step of defaultSteps) {
            await StepModel.findOneAndUpdate(
                { order: step.order }, 
                step, 
                { upsert: true, new: true }
            );
        }
        console.log("[SYSTEM] Default steps synced successfully.");
    } catch (e) {
        console.error("[SYSTEM] Failed to seed default steps:", e);
    }
};

// CONNECT TO DB
if (MONGODB_URI) {
    mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 5000 })
        .then(async () => {
            console.log("✅ MongoDB Connected");
            await seedDefaultSteps();
        })
        .catch(err => console.error("❌ MongoDB Error:", err));
} else {
    console.error("CRITICAL: MONGODB_URI missing");
}

// --- HELPER FUNCTIONS ---
// UPDATED: 5 bytes = 10 hex characters
const generateToken = () => crypto.randomBytes(5).toString('hex').toLowerCase();
const generateKey = () => 'SAIRO-' + crypto.randomBytes(6).toString('hex').toUpperCase();
const getIP = (req) => {
    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) return forwarded.split(',')[0].trim();
    return req.socket.remoteAddress;
};

// --- MIDDLEWARE ---
const isAdmin = (req, res, next) => {
    const auth = req.headers['x-admin-auth'];
    if (auth === ADMIN_PASSWORD) return next();
    return res.status(401).json({ error: "Unauthorized" });
};

// --- IN-MEMORY BLOCKING STORE ---
// Temporary storage for blocked sessions (clears on server restart)
const blockedSessions = new Map();

// --- DYNAMIC CALLBACK HANDLER ---
app.use(async (req, res, next) => {
    if (req.method !== 'GET') return next();
    
    // Skip API and Admin routes immediately
    if (req.path.startsWith('/api') || req.path === '/admin' || req.path === '/chat') return next();
    if (req.path === '/favicon.ico' || req.path === '/ads.txt') return next();
    if (mongoose.connection.readyState === 0) return next();

    try {
        const steps = await StepModel.find({}).sort({ order: 1 });
        let matchedStepIndex = -1;

        // Decode URL to handle encoded characters from ad networks (like %20)
        let decodedUrl = req.originalUrl;
        try { decodedUrl = decodeURIComponent(req.originalUrl); } catch(e) {}
        const originalUrlLower = decodedUrl.toLowerCase();

        // CHECK FOR BLOCKING TOKEN (Bypass Attempt)
        if (originalUrlLower.includes(BLOCKING_TOKEN.toLowerCase())) {
            let session = null;
            if (req.headers.cookie) {
                const match = req.headers.cookie.match(/sairo_session=([^;]+)/);
                if (match) session = await SessionModel.findOne({ token: match[1] });
            }
            if (!session) {
                const ip = getIP(req);
                session = await SessionModel.findOne({ ip }).sort({ createdAt: -1 });
            }

            if (session) {
                // Block for 10 minutes (In-memory)
                blockedSessions.set(session.token, Date.now() + 10 * 60 * 1000);
                return res.redirect(`/keysystem/${session.token}`);
            }
        }

        for (let i = 0; i < steps.length; i++) {
            let dest = steps[i].destinationToken;
            if(!dest) continue;
            dest = dest.trim().toLowerCase();

            // Robust matching: Checks the entire URL (including query params)
            if (originalUrlLower.includes(dest)) {
                matchedStepIndex = i;
                break;
            }
        }

        if (matchedStepIndex !== -1) {
            // FIX: Prevent caching of the callback URL
            res.header('Cache-Control', 'private, no-cache, no-store, must-revalidate');
            res.header('Expires', '-1');
            res.header('Pragma', 'no-cache');

            // FIX: Use Cookie for session tracking (more reliable than IP for mobile users)
            let session = null;
            if (req.headers.cookie) {
                const match = req.headers.cookie.match(/sairo_session=([^;]+)/);
                if (match) {
                    session = await SessionModel.findOne({ token: match[1] });
                }
            }

            // Fallback to IP if no cookie is found
            if (!session) {
                const ip = getIP(req);
                session = await SessionModel.findOne({ ip }).sort({ createdAt: -1 });
            }

            if (!session) {
                return res.redirect('/keysystem?error=session_expired');
            }

            // Only increment if they are exactly on this step
            if (session.step === matchedStepIndex) {
                session.step = matchedStepIndex + 1;
                await session.save();
            }
            
            return res.redirect(`/keysystem/${session.token}`);
        }
        
        // If no step matched, but it's a keysystem route, let it pass to the static file handler
        if (req.path.startsWith('/keysystem')) return next();
        
        next();
    } catch (e) {
        console.error("Callback handler error", e);
        next();
    }
});


// --- API ROUTES ---

// 1. Initialize Session (Called by Script)
app.post('/api/init', async (req, res) => {
    const { hwid, robloxName } = req.body;
    if (!hwid) return res.status(400).json({ error: "No HWID" });
    const ip = getIP(req);

    try {
        // 1. Check if user already has an ACTIVE Key
        const activeKey = await ActiveKeyModel.findOne({ hwid });
        
        // Find existing session or create new
        let session = await SessionModel.findOne({ hwid });

        if (session) {
            // Update IP just in case user moved networks
            session.ip = ip;
            if (robloxName) session.robloxName = robloxName;
            
            if (!activeKey && session.step > 0) {
                 // Logic remains: keep steps if session exists
            }
            await session.save();
            return res.json({ url: `${req.protocol}://${req.get('host')}/keysystem/${session.token}` });
        }

        const token = generateToken();
        session = new SessionModel({ token, hwid, ip, robloxName: robloxName || "Unknown" });
        await session.save();
        res.json({ url: `${req.protocol}://${req.get('host')}/keysystem/${token}` });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: "Internal Error" });
    }
});

// 2. Get Status (Used by Web UI)
app.get('/api/status', async (req, res) => {
    const { token } = req.query;
    if (!token) return res.json({ error: "No Token" });

    try {
        const session = await SessionModel.findOne({ token });
        if (!session) return res.json({ error: "Invalid Session" });

        // Check Independent Key DB
        const activeKey = await ActiveKeyModel.findOne({ hwid: session.hwid });
        const totalSteps = await StepModel.countDocuments();

        let blockedUntil = blockedSessions.get(session.token) || null;
        if (blockedUntil && blockedUntil < Date.now()) {
            blockedSessions.delete(session.token);
            blockedUntil = null;
        }

        res.json({
            step: session.step,
            totalSteps,
            hasActiveKey: !!activeKey,
            key: activeKey ? activeKey.key : null,
            expiresAt: activeKey ? activeKey.expiresAt : null,
            blockedUntil: blockedUntil,
            hwid: session.hwid
        });
    } catch (e) {
        res.status(500).json({ error: "DB Error" });
    }
});

app.get('/api/public-steps', async (req, res) => {
    try {
        const steps = await StepModel.find({}).sort({ order: 1 });
        res.json(steps.map(s => ({ order: s.order, label: s.label, url: s.url })));
    } catch(e) { res.status(500).json([]); }
});

// 3. Claim Key (The "Get Key" Button Action)
app.get('/api/claim', async (req, res) => {
    const { token } = req.query;
    try {
        const session = await SessionModel.findOne({ token });
        if (!session) return res.status(400).json({ success: false, message: "Invalid Session" });

        // Check if key already exists
        const existingKey = await ActiveKeyModel.findOne({ hwid: session.hwid });
        if (existingKey) {
             return res.json({ success: true, key: existingKey.key, expiresAt: existingKey.expiresAt });
        }

        // Verify steps
        const totalSteps = await StepModel.countDocuments();
        if (session.step < totalSteps) {
            return res.json({ success: false, message: `Complete all ${totalSteps} steps first.` });
        }

        // Generate & Save Independent Key
        const newKey = generateKey();
        const expiresAt = new Date(Date.now() + (KEY_EXPIRY_HOURS * 60 * 60 * 1000));

        await ActiveKeyModel.create({
            hwid: session.hwid,
            key: newKey,
            expiresAt: expiresAt
        });

        // Save to history for stats
        await KeyHistoryModel.create({
            hwid: session.hwid,
            key: newKey
        });

        // Update Daily Stats
        const todayStr = new Date().toISOString().split('T')[0];
        await DailyStatsModel.updateOne(
            { date: todayStr },
            { $inc: { count: 1 } },
            { upsert: true }
        );

        // Update User Stats
        await UserStatsModel.updateOne(
            { hwid: session.hwid },
            { $inc: { totalKeys: 1 } },
            { upsert: true }
        );

        res.json({ success: true, key: newKey, expiresAt: expiresAt });
    } catch (e) {
        console.error("Claim Error:", e);
        res.status(500).json({ success: false, message: "Server Error" });
    }
});

// 4. Verify (Used by Roblox Script)
app.get('/api/verify-key', async (req, res) => {
    const { key, hwid } = req.query;
    try {
        // 1. Check Perm Keys
        const permKey = await AdminKeyModel.findOne({ key });
        if (permKey) {
            if (!permKey.boundHwid) return res.json({ status: "pending_bind", message: "Key unbound" });
            if (permKey.boundHwid === hwid) return res.json({ status: "valid", message: "Sairo Premium Key" });
            else return res.json({ status: "invalid_hwid", message: "Key linked to another device" });
        }

        // 2. Check Active Generated Keys (Independent of session)
        const activeKey = await ActiveKeyModel.findOne({ key, hwid });

        if (activeKey) {
            // MongoDB TTL handles expiration, so if it exists, it is valid.
            res.json({ status: "valid", message: "Sairo Key Validated" });
        } else {
            res.json({ status: "invalid", message: "Invalid or Expired Key" });
        }
    } catch (e) {
        res.json({ status: "error", message: "Internal Error" });
    }
});

// 5. Reset Steps & Delete Key (Used by Bot to punish bypassers)
app.post('/api/reset-steps', async (req, res) => {
    const { hwid } = req.body;
    if (!hwid) return res.status(400).json({ error: "No HWID provided" });

    try {
        // 1. Delete the active key if it exists
        await ActiveKeyModel.deleteMany({ hwid });

        // 2. Find the most recent session for this HWID and reset its steps to 0
        const session = await SessionModel.findOne({ hwid }).sort({ createdAt: -1 });
        if (session) {
            session.step = 0;
            await session.save();
            res.json({ success: true, message: "Key deleted and steps reset to 0" });
        } else {
            // Even if session isn't found, we still deleted the key
            res.json({ success: true, message: "Key deleted (no active session found to reset)" });
        }
    } catch (e) {
        console.error("Reset steps error:", e);
        res.status(500).json({ error: "Internal Error" });
    }
});

// Bind endpoint for Perm keys
app.post('/api/bind-key', async (req, res) => {
    const { key, hwid } = req.body;
    try {
        const permKey = await AdminKeyModel.findOne({ key });
        if (!permKey) return res.json({ status: "error", message: "Invalid Key" });
        if (permKey.boundHwid && permKey.boundHwid !== hwid) return res.json({ status: "error", message: "Key already bound" });
        
        permKey.boundHwid = hwid;
        await permKey.save();
        res.json({ status: "success" });
    } catch(e) { res.status(500).json({ status: "error" }); }
});

// --- FEEDBACK API ---
const feedbackCooldowns = new Map();
app.post('/api/feedback', async (req, res) => {
    const ip = getIP(req);
    const now = Date.now();
    
    // 30 seconds cooldown per IP
    if (feedbackCooldowns.has(ip) && now - feedbackCooldowns.get(ip) < 30000) {
        return res.status(429).json({ error: "Please wait 30 seconds between feedbacks." });
    }
    
    const { text, hwid } = req.body;
    if (!text) return res.status(400).json({ error: "Text is required" });

    try {
        // Forward to bot's feedback endpoint
        const response = await fetch('https://bot-lyny.onrender.com/api/feedback', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                player: hwid || 'Website User',
                gameName: 'Sairo Website',
                text: text
            })
        });
        
        if (response.ok) {
            feedbackCooldowns.set(ip, now);
            res.json({ success: true });
        } else {
            res.status(500).json({ error: "Failed to send feedback to bot" });
        }
    } catch (e) {
        console.error("Feedback error:", e);
        res.status(500).json({ error: "Failed to send feedback" });
    }
});

// --- CHAT API (USER) ---
app.post('/api/upload', upload.single('image'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: "No file uploaded" });
    res.json({ imageUrl: `/uploads/${req.file.filename}` });
});

app.get('/api/chat', async (req, res) => {
    const { hwid } = req.query;
    if (!hwid) return res.status(400).json({ error: "No HWID" });
    try {
        const messages = await ChatMessageModel.find({ hwid }).sort({ createdAt: 1 });
        res.json(messages);
    } catch(e) { res.status(500).json({ error: "DB Error" }); }
});

app.post('/api/chat', async (req, res) => {
    const { hwid, text, robloxName, type, imageUrl } = req.body;
    if (!hwid || (!text && !imageUrl)) return res.status(400).json({ error: "Missing fields" });
    try {
        const msg = await ChatMessageModel.create({ 
            hwid, 
            robloxName: robloxName || "Unknown", 
            sender: 'user', 
            text, 
            type: type || 'text', 
            imageUrl 
        });
        
        // Update session unread count for admin
        await ChatSessionModel.findOneAndUpdate(
            { hwid },
            { 
                $inc: { unreadCount: 1 }, 
                robloxName: robloxName || "Unknown",
                updatedAt: new Date() 
            },
            { upsert: true }
        );

        if (adminSocketId) {
            io.to(adminSocketId).emit('new_message', msg);
        }

        res.json({ success: true, message: msg });
    } catch(e) { res.status(500).json({ error: "DB Error" }); }
});

// --- ADMIN API ---
app.post('/api/admin/login', isAdmin, (req, res) => res.json({ success: true }));

app.get('/api/admin/data', isAdmin, async (req, res) => {
    try {
        const dbStatus = mongoose.connection.readyState;
        const steps = await StepModel.find({}).sort({ order: 1 });
        const permKeys = await AdminKeyModel.find({}).sort({ createdAt: -1 });
        const sessions = await SessionModel.find({}).sort({ createdAt: -1 }).limit(20);
        const activeKeys = await ActiveKeyModel.find({}).sort({ createdAt: -1 }).limit(20);
        
        res.json({ dbStatus, steps, permKeys, sessions, activeKeys });
    } catch(e) { res.status(500).json({ error: e.message, dbStatus: 0 }); }
});

app.post('/api/admin/steps', isAdmin, async (req, res) => {
    try {
        const { label, url, destinationToken, order } = req.body;
        const count = await StepModel.countDocuments();
        if (count >= 5) return res.status(400).json({ error: "Max steps reached" });
        await StepModel.create({ label, url, destinationToken, order: order || count + 1 });
        res.json({ success: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/admin/steps/:id', isAdmin, async (req, res) => {
    try {
        await StepModel.deleteOne({ _id: req.params.id });
        res.json({ success: true });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/keys', isAdmin, async (req, res) => {
    try {
        const key = "SAIRO-PERM-" + crypto.randomBytes(6).toString('hex').toUpperCase();
        await AdminKeyModel.create({ key, note: req.body.note });
        res.json({ success: true, key });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// --- ADMIN CHAT API ---
app.get('/api/admin/chats', isAdmin, async (req, res) => {
    try {
        const sessions = await ChatSessionModel.find({}).sort({ updatedAt: -1 });
        const lastMessages = await ChatMessageModel.aggregate([
            { $sort: { createdAt: -1 } },
            { $group: {
                _id: "$hwid",
                text: { $first: "$text" },
                type: { $first: "$type" },
                createdAt: { $first: "$createdAt" },
                sender: { $first: "$sender" }
            }}
        ]);

        const enrichedSessions = sessions.map(s => {
            const lastMsg = lastMessages.find(m => m._id === s.hwid);
            return {
                ...s.toObject(),
                lastMessage: lastMsg ? (lastMsg.type === 'image' ? 'Sent an image' : lastMsg.text) : null,
                lastMessageAt: lastMsg ? lastMsg.createdAt : null,
                lastSender: lastMsg ? lastMsg.sender : null
            };
        });

        res.json(enrichedSessions);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/chats/:hwid', isAdmin, async (req, res) => {
    try {
        const messages = await ChatMessageModel.find({ hwid: req.params.hwid }).sort({ createdAt: 1 });
        // Mark as read
        await ChatSessionModel.findOneAndUpdate({ hwid: req.params.hwid }, { unreadCount: 0, lastSeen: new Date() });
        res.json(messages);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/chats/:hwid', isAdmin, async (req, res) => {
    try {
        const { text, type, imageUrl } = req.body;
        const msg = await ChatMessageModel.create({ 
            hwid: req.params.hwid, 
            sender: 'admin', 
            text, 
            type: type || 'text', 
            imageUrl 
        });
        
        const userSocketId = connectedUsers.get(req.params.hwid);
        if (userSocketId) {
            io.to(userSocketId).emit('new_message', msg);
        }

        res.json({ success: true, message: msg });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// Admin Action: Complete Step for User
app.post('/api/admin/complete-step/:hwid', isAdmin, async (req, res) => {
    try {
        const session = await SessionModel.findOne({ hwid: req.params.hwid }).sort({ createdAt: -1 });
        if (!session) return res.status(404).json({ error: "Session not found" });
        
        const totalSteps = await StepModel.countDocuments();
        if (session.step < totalSteps) {
            session.step += 1;
            await session.save();
        }
        res.json({ success: true, newStep: session.step });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/session/:hwid', isAdmin, async (req, res) => {
    try {
        const session = await SessionModel.findOne({ hwid: req.params.hwid }).sort({ createdAt: -1 });
        res.json(session);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/status', isAdmin, (req, res) => {
    res.json({ online: !!adminSocketId });
});

app.get('/api/chat/admin-status', async (req, res) => {
    res.json({ online: !!adminSocketId });
});

// --- ADS.TXT ROUTE (GOOGLE ADSENSE) ---
app.get('/ads.txt', (req, res) => {
    res.set('Content-Type', 'text/plain');
    res.send('google.com, pub-9620604283621356, DIRECT, f08c47fec0942fa0');
});

// --- STATIC FILES ---
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

app.get('/keysystem/:token', (req, res) => {
    // Set a cookie so we can track the user reliably even if their IP changes (e.g., mobile networks)
    res.cookie('sairo_session', req.params.token, { maxAge: 24 * 60 * 60 * 1000, httpOnly: true });
    res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/keysystem', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'chat.html')));
app.get('/chat', (req, res) => res.sendFile(path.join(__dirname, 'chat.html')));
app.get('*', (req, res) => res.redirect('/'));

server.listen(3000, () => console.log(`🚀 Sairo Server running`));