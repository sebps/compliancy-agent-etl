import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { createHash } from 'crypto';

if (!process.env.OUTPUT_URL || !process.env.DATA_URL) {
    throw new Error("Missing OUTPUT_URL or DATA_URL environment variables");
}

// --- Configuration ---
const OUTPUT_FILE = process.env.OUTPUT_URL || '../storage/output/output.ndjson';
const DATA_URL = process.env.DATA_URL || '../storage/data/data.ndjson';

// --- Main Processor Function ---
async function load() {
    console.log(`🏭 [LOAD] Loading processed data from ${OUTPUT_FILE}...`);

    if (!fs.existsSync(OUTPUT_FILE)) {
        throw new Error(`Input file not found: ${OUTPUT_FILE}`);
    }

    const inputFile = fs.readFileSync(OUTPUT_FILE, 'utf-8');

    const dataDir = path.dirname(DATA_URL);
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

    fs.writeFileSync(DATA_URL, inputFile);
    console.log("✅ Data moved successfully");
}

export default async function run() {
    if (!process.env.OUTPUT_URL) throw new Error("Missing  OUTPUT_URL");
    try {
        await load();
    } catch (e) {
        console.error("❌", e.message);
        throw e;
    }
}