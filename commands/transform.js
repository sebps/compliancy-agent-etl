import fs from 'fs';
import path from 'path';
import { z } from 'zod';
import { createHash } from 'crypto';
import { ChatDeepSeek } from "@langchain/deepseek";
import { fileURLToPath } from 'url';
import pLimit from 'p-limit'; // Requires: npm install p-limit

if (!process.env.INPUT_URL || !process.env.OUTPUT_URL) {
    throw new Error("Missing INPUT_URL or OUTPUT_URL environment variables");
}

// --- Configuration ---
const INPUT_FILE = process.env.INPUT_URL || '../storage/input/data.json';
const OUTPUT_FILE = process.env.OUTPUT_URL || '../storage/output/data.ndjson';
// CONCURRENCY LIMIT: Adjust based on your API tier (e.g., 5-10 for standard keys)
const MAX_CONCURRENCY = 10; 

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- LLM Setup ---
const llm = new ChatDeepSeek({
    apiKey: process.env.DEEPSEEK_API_KEY,
    model: "deepseek-chat",
    temperature: 0,
});

// --- Schemas ---
const ValidationDocumentSchema = z.object({
    isRelevant: z.boolean().describe("True if the table is a structured list of products/substances AND its columns map to the target fields."),
    reason: z.string().describe("Explain why the table is relevant or why it was rejected."),
});

const AgentDocumentSchema = z.object({
    id: z.string().optional(),
    product: z.string().describe("The human-friendly name of the product or substance."),
    content: z.string().describe("A summary string combining product, usage, and condition."),
    allowed: z.boolean().describe("true if allowed/authorized, false if prohibited."),
    usage: z.string().describe("The specific use case or category."),
    condition: z.string().describe("Any limits, warnings, or restrictions."),
});

const validator = llm.withStructuredOutput(ValidationDocumentSchema);
const transformer = llm.withStructuredOutput(AgentDocumentSchema);

// --- Main Transform Function ---
async function transform() {
    console.log(`🏭 [PROCESSOR] Loading raw data from ${INPUT_FILE}...`);

    if (!fs.existsSync(INPUT_FILE)) {
        throw new Error(`Input file not found: ${INPUT_FILE}`);
    }

    const rawData = JSON.parse(fs.readFileSync(INPUT_FILE, 'utf-8'));

    const outputDir = path.dirname(OUTPUT_FILE);
    if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

    const writeStream = fs.createWriteStream(OUTPUT_FILE, { flags: 'w' });
    console.log(`💾 [STREAM] Writing NDJSON to ${OUTPUT_FILE} with concurrency ${MAX_CONCURRENCY}...`);

    let processedCount = 0;
    let skippedCount = 0;
    const limit = pLimit(MAX_CONCURRENCY); // Create concurrency limiter

    // --- First Pass: Relevance Check (Sequential is fine here as tables are few) ---
    const relevantTables = [];
    for (let tIndex = 0; tIndex < rawData.length; tIndex++) {
        const table = rawData[tIndex];
        const { metadata = {}, data = [] } = table;
        console.log(`\n🔍 Checking Table ${tIndex + 1}/${rawData.length}: "${metadata.title || 'Untitled'}" (${data.length} rows)`);

        try {
            const validationCheck = await validator.invoke(
                `Analyze this table metadata. Is it relevant for product compliance?
                 CRITERIA: Must contain products with usage/conditions/permissions.
                 METADATA: ${JSON.stringify(metadata)}`
            );

            if (validationCheck.isRelevant) {
                relevantTables.push({ tIndex, table });
                console.log(`   ✅ RELEVANT: ${validationCheck.reason}`);
            } else {
                console.log(`   🚫 SKIPPED: ${validationCheck.reason}`);
                skippedCount += data.length;
            }
        } catch (err) {
            console.error(`   ⚠️ VALIDATION ERROR: ${err.message}`);
            skippedCount += data.length;
        }
    }

    // --- Second Pass: Parallel Row Transformation ---
    const seenHashes = new Set();
    const allPromises = [];

    for (const { tIndex, table } of relevantTables) {
        const { metadata = {}, data = [] } = table;
        console.log(`\n⚡ Queuing Table "${metadata.title}" (${data.length} rows)...`);

        // Map every row to a limited promise
        const tablePromises = data.map((row, rIndex) => {
            return limit(async () => {
                try {
                    const prompt = `
                    Extract product compliance data.
                    CONTEXT: Table "${metadata.title}"
                    ROW: ${JSON.stringify(row)}
                    INSTRUCTIONS: Identify 'product', 'allowed' (bool), 'usage', 'condition', and summary 'content'.
                    `;

                    const doc = await transformer.invoke(prompt);

                    if (!doc.product || doc.product.trim().length < 2) {
                        skippedCount++;
                        return;
                    }

                    const finalId = (doc.id && doc.id.length > 1) ? doc.id : `T${tIndex}-R${rIndex}`;

                    const finalDoc = {
                        id: finalId,
                        product: doc.product,
                        content: doc.content,
                        allowed: doc.allowed,
                        usage: doc.usage || "General",
                        condition: doc.condition || "None",
                        metadata: { ...metadata, ...row },
                        hash: '' 
                    };

                    const hashSource = `${finalDoc.product}||${finalDoc.usage}||${finalDoc.condition}||${finalDoc.allowed}`;
                    finalDoc.hash = createHash('sha256').update(hashSource).digest('hex');

                    // Check duplicate (Not strictly thread-safe in JS but fine for single-threaded Node event loop)
                    if (seenHashes.has(finalDoc.hash)) {
                        skippedCount++;
                        return;
                    }
                    seenHashes.add(finalDoc.hash);

                    // Atomic write to stream
                    const jsonLine = JSON.stringify(finalDoc);
                    writeStream.write(jsonLine + '\n');
                    
                    processedCount++;
                    if (processedCount % 5 === 0) process.stdout.write(`   Processed: ${processedCount} docs...\r`);

                } catch (err) {
                    console.error(`   ⚠️  Row ${rIndex} Failed: ${err.message}`);
                    skippedCount++;
                }
            });
        });

        allPromises.push(...tablePromises);
    }

    // Wait for all tasks to complete
    console.log(`\n⏳ Waiting for ${allPromises.length} tasks to complete...`);
    await Promise.all(allPromises);

    writeStream.end();

    console.log(`\n===========================================`);
    console.log(`✨ Processing Complete!`);
    console.log(`✅ Documents Written: ${processedCount}`);
    console.log(`🗑️  Rows Skipped:     ${skippedCount}`);
    console.log(`💾 Output File:       ${OUTPUT_FILE}`);
    console.log(`===========================================\n`);

    return processedCount;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    if (!process.env.DEEPSEEK_API_KEY) {
        console.error("❌ Error: Missing DEEPSEEK_API_KEY");
        process.exit(1);
    }
    transform().catch(console.error);
}

export default async function run() {
    if (!process.env.INPUT_URL || !process.env.OUTPUT_URL || !process.env.DEEPSEEK_API_KEY) {
        throw new Error("Missing required env vars");
    }
    await transform();
}