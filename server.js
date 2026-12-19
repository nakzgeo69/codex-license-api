const express = require('express');
const path = require('path');
const mongoose = require('mongoose');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const fs = require('fs');
const app = express();

// ============================================================
// CONFIG — ENV VARS (with safe fallbacks para hindi mag-break)
// ============================================================
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "CodexSquad101";
const MONGO_URI = process.env.MONGO_URI || "mongodb+srv://geodevz69:geodevz69@cluster0.leanvjg.mongodb.net/?retryWrites=true&w=majority";

// ⚠️ IMPORTANT: I-set ang ADMIN_PASSWORD at MONGO_URI sa Render env vars
// ⚠️ I-rotate ang MongoDB password ASAP (naka-leak na sa code)

app.use(cors());
app.use(express.json({ limit: '10kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
// RATE LIMITING
// ============================================================
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 200,
    message: { status: "error", message: "Too many requests, please try again later." }
});

const adminLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    message: { status: "error", message: "Too many admin requests." }
});

app.use('/verify', limiter);
app.use('/verify-reseller', limiter);
app.use('/api/', limiter);
app.use('/get-latest-script', limiter);
app.use('/list', adminLimiter);
app.use('/generate', adminLimiter);
app.use('/toggle-pause', adminLimiter);
app.use('/delete', adminLimiter);
app.use('/list-reseller', adminLimiter);

// ============================================================
// MONGODB
// ============================================================
mongoose.connect(MONGO_URI)
  .then(() => console.log('✅ Connected to MongoDB Atlas!'))
  .catch(err => console.error('❌ MongoDB connection error:', err));

const keySchema = new mongoose.Schema({
    key: { type: String, unique: true, required: true, index: true },
    hwid: { type: String, default: "WALA_PA" },
    status: { type: String, default: "UNUSED" },
    duration: { type: Number, required: true },
    unit: { type: String, required: true },
    expires: { type: Date, default: null },
    pausedTimeLeft: { type: Number, default: null },
    createdAt: { type: Date, default: Date.now },
    source: { type: String, default: "MAIN" },
    resellerId: { type: String, default: null, index: true }
});

// Additional indexes for performance
keySchema.index({ source: 1, resellerId: 1 });
keySchema.index({ hwid: 1 });

const LicenseKey = mongoose.model('LicenseKey', keySchema);

// ============================================================
// HELPERS
// ============================================================
function generateRandomString(length) {
    // Cryptographically secure random
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const bytes = crypto.randomBytes(length);
    let result = '';
    for (let i = 0; i < length; i++) {
        result += chars[bytes[i] % chars.length];
    }
    return result;
}

function calculateExpiry(unit, duration) {
    let expires = new Date();
    if (unit === 'seconds') expires.setSeconds(expires.getSeconds() + duration);
    else if (unit === 'minutes') expires.setMinutes(expires.getMinutes() + duration);
    else if (unit === 'hours') expires.setHours(expires.getHours() + duration);
    else if (unit === 'days') expires.setDate(expires.getDate() + duration);
    else if (unit === 'months') expires.setMonth(expires.getMonth() + duration);
    else if (unit === 'years') expires.setFullYear(expires.getFullYear() + duration);
    return expires;
}

function normalizeHwid(h) {
    if (!h) return "";
    return String(h).trim().toLowerCase();
}

// Fixed: exact match lang, huwag includes("nil") para hindi false positive
function isTempHwid(h) {
    if (!h) return true;
    const s = normalizeHwid(h);
    return s === "" 
        || s === "wala_pa" 
        || s === "null" 
        || s === "undefined"
        || s === "unknown"
        || s === "web-nil-nil-nil" 
        || s === "web-nil-true-nil" 
        || s === "web-nil-false-nil"
        || s.startsWith("web-fallback-")
        || s.startsWith("web-uid-");
}

const ALLOWED_UNITS = ['seconds', 'minutes', 'hours', 'days', 'months', 'years'];

function validateDurationUnit(duration, unit) {
    if (!duration || !unit) return { ok: false, message: "Missing duration or unit" };
    const dur = parseInt(duration, 10);
    if (!Number.isFinite(dur) || dur <= 0 || dur > 3650) {
        return { ok: false, message: "Invalid duration (must be 1-3650)" };
    }
    if (!ALLOWED_UNITS.includes(unit)) {
        return { ok: false, message: "Invalid unit" };
    }
    return { ok: true, duration: dur, unit };
}

function safeCompare(a, b) {
    if (!a || !b) return false;
    const bufA = Buffer.from(String(a));
    const bufB = Buffer.from(String(b));
    if (bufA.length !== bufB.length) return false;
    try {
        return crypto.timingSafeEqual(bufA, bufB);
    } catch (e) {
        return false;
    }
}

function formatExpiryPHT(expires) {
    if (!expires) return null;
    let phtExpires = new Date(expires.getTime() + (8 * 60 * 60 * 1000));
    return phtExpires.toISOString().replace('Z', '');
}

// ============================================================
// 1. MAIN GENERATE (Admin)
// ============================================================
app.get('/generate', async (req, res) => {
    const { password, duration, unit } = req.query;
    if (!safeCompare(password, ADMIN_PASSWORD)) {
        return res.status(401).json({ status: "error", message: "Invalid Admin Password" });
    }

    const validation = validateDurationUnit(duration, unit);
    if (!validation.ok) {
        return res.status(400).json({ status: "error", message: validation.message });
    }

    try {
        // Retry on collision
        let key, newKey;
        for (let attempt = 0; attempt < 5; attempt++) {
            key = `CODEX-${generateRandomString(4)}-${generateRandomString(4)}`;
            newKey = new LicenseKey({ 
                key, 
                duration: validation.duration, 
                unit: validation.unit, 
                source: "MAIN" 
            });
            try {
                await newKey.save();
                return res.json({ status: "success", key: key });
            } catch (err) {
                if (err.code === 11000) continue; // duplicate, retry
                throw err;
            }
        }
        return res.status(500).json({ status: "error", message: "Failed to generate unique key" });
    } catch (err) {
        console.error("Generate error:", err);
        res.status(500).json({ status: "error", message: "Database Error" });
    }
});

// ============================================================
// 2. RESELLER GENERATE (FIXED — huwag i-lock sa HWID ng reseller)
// ============================================================
app.post('/api/reseller-generate', async (req, res) => {
    const { resellerKey, duration, unit } = req.body;
    if (!resellerKey || !duration || !unit) {
        return res.status(400).json({ status: "error", message: "Missing required fields" });
    }

    const validation = validateDurationUnit(duration, unit);
    if (!validation.ok) {
        return res.status(400).json({ status: "error", message: validation.message });
    }

    try {
        const resellerData = await LicenseKey.findOne({ key: resellerKey });
        if (!resellerData || resellerData.source !== "MAIN") {
            return res.status(401).json({ status: "error", message: "Invalid Reseller Key" });
        }
        if (resellerData.status === "PAUSED") {
            return res.status(403).json({ status: "error", message: "Reseller Access Revoked" });
        }
        if (resellerData.status === "UNUSED") {
            return res.status(403).json({ status: "error", message: "Please activate your reseller key first" });
        }
        if (resellerData.status === "EXPIRED" || (resellerData.status === "ACTIVE" && new Date() > resellerData.expires)) {
            return res.status(403).json({ status: "error", message: "Your Key Expired" });
        }

        // ✅ FIXED: Huwag i-set ang hwid sa generated key
        // Ang generated key ay para sa END USER, hindi sa reseller
        // Dapat UNUSED at walang HWID hanggang mag-first verify ang end user
        let key, newKey;
        for (let attempt = 0; attempt < 5; attempt++) {
            key = `CODEX-${generateRandomString(4)}-${generateRandomString(4)}`;
            newKey = new LicenseKey({ 
                key, 
                duration: validation.duration, 
                unit: validation.unit, 
                source: "RESELLER",
                resellerId: resellerKey
                // hwid: default "WALA_PA" — para sa end user
            });
            try {
                await newKey.save();
                return res.json({ status: "success", key: key });
            } catch (err) {
                if (err.code === 11000) continue;
                throw err;
            }
        }
        return res.status(500).json({ status: "error", message: "Failed to generate unique key" });
    } catch (err) {
        console.error("Reseller generate error:", err);
        res.status(500).json({ status: "error", message: "Server Error" });
    }
});

// ============================================================
// 3. CLIENT VERIFY
// ============================================================
app.post('/verify', async (req, res) => {
    const { key, hwid } = req.body;
    if (!key || !hwid) {
        return res.status(400).json({ status: "error", message: "Missing Data" });
    }
    if (typeof key !== 'string' || typeof hwid !== 'string') {
        return res.status(400).json({ status: "error", message: "Invalid input type" });
    }

    try {
        const keyData = await LicenseKey.findOne({ key: key });
        if (!keyData) {
            return res.status(404).json({ status: "invalid", message: "Key not found" });
        }

        if (keyData.status === "PAUSED") {
            return res.status(403).json({ status: "paused", message: "Key Successfully Hold!" });
        }

        if (keyData.status === "EXPIRED") {
            return res.status(403).json({ status: "expired", message: "Key expired" });
        }

        if (keyData.status === "UNUSED") {
            keyData.expires = calculateExpiry(keyData.unit, keyData.duration);
            keyData.hwid = normalizeHwid(hwid);
            keyData.status = "ACTIVE";
            keyData.resellerId = key; // ✅ set resellerId para sa /list-reseller
            await keyData.save();

            return res.json({ 
                status: "success", 
                message: "Key activated!", 
                expires: formatExpiryPHT(keyData.expires) 
            });
        }

        if (keyData.status === "ACTIVE") {
            const savedHwid = normalizeHwid(keyData.hwid);
            const incomingHwid = normalizeHwid(hwid);

            if (savedHwid !== incomingHwid) {
                if (isTempHwid(keyData.hwid)) {
                    keyData.hwid = incomingHwid;
                    await keyData.save();
                } else {
                    console.warn(`HWID mismatch for key ${key}: saved=${savedHwid}, incoming=${incomingHwid}`);
                    return res.status(403).json({ status: "hwid_mismatch", message: "Key locked to another device" });
                }
            }

            if (new Date() > keyData.expires) {
                keyData.status = "EXPIRED";
                await keyData.save();
                return res.status(403).json({ status: "expired", message: "Key expired" });
            }

            return res.json({ 
                status: "success", 
                message: "Valid", 
                expires: formatExpiryPHT(keyData.expires) 
            });
        }

        return res.status(403).json({ status: "invalid", message: "Invalid key status" });
    } catch (err) {
        console.error("Verify error:", err);
        res.status(500).json({ status: "error", message: "Server Error" });
    }
});

// ============================================================
// 4. RESELLER VERIFY (FIXED — HWID lock, no overwrite)
// ============================================================
app.post('/verify-reseller', async (req, res) => {
    const { key, hwid } = req.body;
    if (!key || !hwid) {
        return res.status(400).json({ status: "error", message: "Missing Key or Device ID" });
    }
    if (typeof key !== 'string' || typeof hwid !== 'string') {
        return res.status(400).json({ status: "error", message: "Invalid input type" });
    }

    try {
        const keyData = await LicenseKey.findOne({ key: key });
        if (!keyData) {
            return res.status(404).json({ status: "invalid", message: "Key not found" });
        }
        if (keyData.source !== "MAIN") {
            return res.status(403).json({ status: "error", message: "Not a Main Key" });
        }
        if (keyData.status === "PAUSED") {
            return res.status(403).json({ status: "paused", message: "Key is paused" });
        }
        if (keyData.status === "EXPIRED") {
            return res.status(403).json({ status: "expired", message: "Your Key Expired" });
        }

        const incomingHwid = normalizeHwid(hwid);

        if (keyData.status === "UNUSED") {
            keyData.expires = calculateExpiry(keyData.unit, keyData.duration);
            keyData.hwid = incomingHwid;
            keyData.status = "ACTIVE";
            keyData.resellerId = key;
            await keyData.save();
        } else if (keyData.status === "ACTIVE") {
            const savedHwid = normalizeHwid(keyData.hwid);

            if (savedHwid !== incomingHwid) {
                // ✅ FIXED: Huwag i-overwrite ang HWID kung may existing na
                if (isTempHwid(keyData.hwid)) {
                    keyData.hwid = incomingHwid;
                    await keyData.save();
                } else {
                    console.warn(`Reseller HWID mismatch for key ${key}: saved=${savedHwid}, incoming=${incomingHwid}`);
                    return res.status(403).json({ status: "hwid_mismatch", message: "Key locked to another device" });
                }
            }

            if (new Date() > keyData.expires) {
                keyData.status = "EXPIRED";
                await keyData.save();
                return res.status(403).json({ status: "expired", message: "Your Key Expired" });
            }
        } else {
            return res.status(403).json({ status: "error", message: "Invalid key status" });
        }

        // ✅ AUTO-MIGRATE (fixed: normalized HWID + only active expired old keys)
        const oldResellerKey = await LicenseKey.findOne({ 
            hwid: incomingHwid, 
            source: "MAIN", 
            key: { $ne: key },
            status: { $in: ["ACTIVE", "EXPIRED"] }
        });

        if (oldResellerKey) {
            console.log(`Auto-migrating reseller keys: ${oldResellerKey.key} -> ${key}`);
            await LicenseKey.updateMany(
                { source: "RESELLER", resellerId: oldResellerKey.key },
                { $set: { resellerId: key } }
            );
        }

        return res.json({ status: "success", message: "Valid Key Found" });
    } catch (err) {
        console.error("Verify-reseller error:", err);
        res.status(500).json({ status: "error", message: "Server Error" });
    }
});

// ============================================================
// 5. LIST ALL KEYS (Admin)
// ============================================================
app.get('/list', async (req, res) => {
    if (!safeCompare(req.query.password, ADMIN_PASSWORD)) {
        return res.status(401).json({ status: "error", message: "Invalid Admin Password" });
    }
    try {
        const keys = await LicenseKey.find()
            .select('key hwid status duration unit expires pausedTimeLeft createdAt source resellerId')
            .lean();
        const formattedData = {};
        keys.forEach(k => {
            formattedData[k.key] = {
                hwid: k.hwid, 
                status: k.status, 
                duration: k.duration, 
                unit: k.unit,
                expires: k.expires, 
                pausedTimeLeft: k.pausedTimeLeft, 
                createdAt: k.createdAt ? k.createdAt.getTime() : 0,
                source: k.source || "MAIN", 
                resellerId: k.resellerId 
            };
        });
        res.json(formattedData);
    } catch (err) {
        console.error("List error:", err);
        res.status(500).json({ status: "error" });
    }
});

// ============================================================
// 6. LIST RESELLER KEYS (FIXED — huwag i-leak ang ibang keys)
// ============================================================
app.get('/list-reseller', async (req, res) => {
    const { resellerKey } = req.query;
    if (!resellerKey) {
        return res.status(400).json({ status: "error", message: "Missing Reseller Key" });
    }
    
    try {
        const resellerData = await LicenseKey.findOne({ key: resellerKey });
        if (!resellerData || resellerData.source !== "MAIN") {
            return res.status(404).json({ status: "error", message: "Reseller not found" });
        }

        // ✅ FIXED: Gamitin lang ang resellerId (huwag hwid) para walang leak
        const keys = await LicenseKey.find({ 
            source: "RESELLER", 
            resellerId: resellerKey
        }).select('key hwid status duration unit expires pausedTimeLeft createdAt source').lean();

        const formattedData = {};
        keys.forEach(k => {
            formattedData[k.key] = {
                hwid: k.hwid, 
                status: k.status, 
                duration: k.duration, 
                unit: k.unit,
                expires: k.expires, 
                pausedTimeLeft: k.pausedTimeLeft, 
                createdAt: k.createdAt ? k.createdAt.getTime() : 0,
                source: k.source
            };
        });
        res.json(formattedData);
    } catch (err) {
        console.error("List-reseller error:", err);
        res.status(500).json({ status: "error" });
    }
});

// ============================================================
// 7. TOGGLE PAUSE (FIXED — handle EXPIRED, null pausedTimeLeft)
// ============================================================
app.get('/toggle-pause', async (req, res) => {
    const { password, key } = req.query;
    if (!safeCompare(password, ADMIN_PASSWORD)) {
        return res.status(401).json({ status: "error", message: "Invalid Admin Password" });
    }
    if (!key) {
        return res.status(400).json({ status: "error", message: "Missing key" });
    }

    try {
        const keyData = await LicenseKey.findOne({ key: key });
        if (!keyData) {
            return res.status(404).json({ status: "error", message: "Key not found" });
        }

        if (keyData.status === "ACTIVE") {
            let timeLeft = new Date(keyData.expires) - new Date();
            if (timeLeft < 0) timeLeft = 0;
            keyData.pausedTimeLeft = timeLeft; 
            keyData.status = "PAUSED";
            await keyData.save();
            return res.json({ status: "success", message: "Key Successfully Hold!" });
        } else if (keyData.status === "PAUSED") {
            if (keyData.pausedTimeLeft == null) {
                return res.status(500).json({ status: "error", message: "Corrupted pause state" });
            }
            let newExpires = new Date(); 
            newExpires.setMilliseconds(newExpires.getMilliseconds() + keyData.pausedTimeLeft);
            keyData.expires = newExpires; 
            keyData.pausedTimeLeft = null; 
            keyData.status = "ACTIVE";
            await keyData.save();
            return res.json({ status: "success", message: "Key Successfully Resumed!" });
        }

        return res.json({ status: "error", message: `Cannot pause ${keyData.status} key` });
    } catch (err) {
        console.error("Toggle-pause error:", err);
        res.status(500).json({ status: "error" });
    }
});

// ============================================================
// 8. DELETE KEY (FIXED — cascade delete reseller keys)
// ============================================================
app.get('/delete', async (req, res) => {
    const { password, key } = req.query;
    if (!safeCompare(password, ADMIN_PASSWORD)) {
        return res.status(401).json({ status: "error", message: "Invalid Admin Password" });
    }
    if (!key) {
        return res.status(400).json({ status: "error", message: "Missing key" });
    }

    try {
        const keyData = await LicenseKey.findOne({ key: key });
        if (!keyData) {
            return res.status(404).json({ status: "error", message: "Not found" });
        }

        // ✅ FIXED: Cascade delete reseller keys kung MAIN key
        if (keyData.source === "MAIN") {
            const deletedReseller = await LicenseKey.deleteMany({ 
                source: "RESELLER", 
                resellerId: key 
            });
            console.log(`Cascade deleted ${deletedReseller.deletedCount} reseller keys for ${key}`);
        }

        await LicenseKey.findOneAndDelete({ key: key });
        return res.json({ status: "success", message: "Keys Successfully Deleted" });
    } catch (err) {
        console.error("Delete error:", err);
        res.status(500).json({ status: "error" });
    }
});

// ============================================================
// 9. GET LATEST SCRIPT (FIXED — base64 encode)
// ============================================================
app.post('/get-latest-script', async (req, res) => {
    const { key, hwid } = req.body;
    if (!key || !hwid) {
        return res.status(400).json({ status: "error", message: "Missing Data" });
    }

    try {
        const keyData = await LicenseKey.findOne({ key: key });
        if (!keyData) {
            return res.status(404).json({ status: "error", message: "Key not found" });
        }
        if (keyData.status === "PAUSED") {
            return res.status(403).json({ status: "error", message: "Key is paused" });
        }
        if (keyData.status === "EXPIRED") {
            return res.status(403).json({ status: "error", message: "Key expired" });
        }

        const incomingHwid = normalizeHwid(hwid);

        if (keyData.status === "UNUSED") {
            keyData.expires = calculateExpiry(keyData.unit, keyData.duration);
            keyData.hwid = incomingHwid;
            keyData.status = "ACTIVE";
            await keyData.save();
        } else if (keyData.status === "ACTIVE") {
            const savedHwid = normalizeHwid(keyData.hwid);

            if (savedHwid !== incomingHwid) {
                if (isTempHwid(keyData.hwid)) {
                    keyData.hwid = incomingHwid;
                    await keyData.save();
                } else {
                    return res.status(403).json({ status: "error", message: "Key locked" });
                }
            }
            if (new Date() > keyData.expires) {
                keyData.status = "EXPIRED";
                await keyData.save();
                return res.status(403).json({ status: "error", message: "Key expired" });
            }
        } else {
            return res.status(403).json({ status: "error", message: "Invalid key status" });
        }

        const scriptPath = path.join(__dirname, 'latest_script.lua');
        if (!fs.existsSync(scriptPath)) {
            return res.status(500).json({ status: "error", message: "Script file not found." });
        }

        const scriptContent = fs.readFileSync(scriptPath, 'utf8');
        const base64Script = Buffer.from(scriptContent, 'utf8').toString('base64');
        return res.json({ status: "success", script: base64Script });
    } catch (err) {
        console.error("Get-script error:", err);
        res.status(500).json({ status: "error", message: "Server Error" });
    }
});

// ============================================================
// HEALTH CHECK
// ============================================================
app.get('/health', (req, res) => {
    res.json({ 
        status: 'ok', 
        timestamp: Date.now(),
        mongoState: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
    });
});

// ============================================================
// GLOBAL ERROR HANDLER
// ============================================================
app.use((err, req, res, next) => {
    console.error("Unhandled error:", err);
    res.status(500).json({ status: "error", message: "Internal Server Error" });
});

// ============================================================
// PROCESS HANDLERS
// ============================================================
process.on('unhandledRejection', (err) => {
    console.error('Unhandled Rejection:', err);
});

process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err);
});

// ============================================================
// START SERVER
// ============================================================
const PORT = process.env.PORT || 10000;
const server = app.listen(PORT, () => console.log(`🚀 Main Server running on port ${PORT}`));

process.on('SIGTERM', async () => {
    console.log('SIGTERM received, closing...');
    await mongoose.connection.close();
    server.close(() => process.exit(0));
});
