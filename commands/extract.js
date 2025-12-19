import 'dotenv/config';
import axios from 'axios';
import * as cheerio from 'cheerio';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { z } from "zod";
import { ChatDeepSeek } from "@langchain/deepseek";
import puppeteer from 'puppeteer'; // Added Puppeteer import

if (!process.env.FILE_URL || !process.env.INPUT_URL) {
    throw new Error("Missing FILE_URL or INPUT_URL environment variables");
}

// --- Configuration ---
const FILE_URL = process.env.FILE_URL || 'https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:02009R1223-20190813';
const INPUT_URL = process.env.INPUT_URL || '../storage/input/data.json';
// New Config: Select 'http' (Axios) or 'browser' (Puppeteer)
const FETCH_MODE = process.env.FETCH_MODE || 'http'; 

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- LLM Setup ---
const llm = new ChatDeepSeek({
    apiKey: process.env.DEEPSEEK_API_KEY,
    model: "deepseek-chat",
    temperature: 0,
});

const TableMetadataSchema = z.object({
    title: z.string().describe("The cleaned, authoritative title of this table/annex."),
    columns: z.array(z.string()).describe("The list of semantic column headers."),
    header_rows_detected: z.number().describe("How many rows at the top seem to be headers?")
});

const extractor = llm.withStructuredOutput(TableMetadataSchema);

// --- Helper: Matrix Header Resolution ---
function resolvePhysicalStructure($, tableNode) {
    let headerRows = tableNode.find('thead tr');
    if (headerRows.length === 0) headerRows = tableNode.find('tr').slice(0, 3);

    const grid = Array.from({ length: headerRows.length }, () => new Array(100).fill(null));

    headerRows.each((rowIndex, rowElem) => {
        const cells = $(rowElem).find('th, td');
        let colIndex = 0;
        cells.each((_, cellElem) => {
            const cell = $(cellElem);
            const rowspan = parseInt(cell.attr('rowspan') || '1', 10);
            const colspan = parseInt(cell.attr('colspan') || '1', 10);
            
            // Skip filled slots
            while (grid[rowIndex][colIndex] !== null) colIndex++;

            for (let r = 0; r < rowspan; r++) {
                for (let c = 0; c < colspan; c++) {
                    const targetRow = rowIndex + r;
                    if (grid[targetRow]) grid[targetRow][colIndex + c] = cell.text().trim();
                }
            }
            colIndex += colspan;
        });
    });

    const usedWidth = grid[0] ? grid[0].findIndex(val => val === undefined) : 0; 
    const finalWidth = usedWidth === -1 ? 100 : usedWidth; 

    const draftHeaders = [];
    for (let c = 0; c < finalWidth; c++) {
        const parts = [];
        for (let r = 0; r < headerRows.length; r++) {
            const val = grid[r][c];
            if (val && val !== 'null' && parts[parts.length - 1] !== val) parts.push(val);
        }
        draftHeaders.push(parts.join(' > ') || `col_${c}`);
    }

    return { 
        draftHeaders: draftHeaders.filter(h => !h.startsWith('col_') || h === 'col_0'),
        totalPhysicalCols: finalWidth 
    };
}

// --- Helper: Fetch HTML (Browser vs HTTP) ---
async function fetchHtml(url) {
    if (FETCH_MODE === 'browser') {
        console.log(`🌐 [FETCHER] Mode: BROWSER (Puppeteer). Launching...`);
        const browser = await puppeteer.launch({
            // Set to false to see the window (useful for debugging)
            headless: false, 
            defaultViewport: null,
            args: ['--start-maximized', '--no-sandbox', '--disable-setuid-sandbox']
        });
        
        const page = await browser.newPage();
        
        // 1. Set User Agent (Masks Puppeteer as a real Chrome browser)
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        try {
            console.log("   👉 Navigating to page...");
            // 2. Initial Navigation - strict wait not required here yet
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });

            console.log("   ⏳ Waiting for WAF/Redirect logic...");
            
            // 3. THE FIX: Explicitly wait for the WAF reload to happen.
            // We wait for the network to be idle (meaning the reload has finished).
            // We verify if a navigation is triggered.
            try {
                // Wait up to 15 seconds for a navigation (reload) to trigger and finish
                await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15000 });
                console.log("   ✅ WAF Reload likely completed.");
            } catch (e) {
                console.log("   ℹ️ No reload triggered, or it happened too fast. Proceeding...");
            }

            // 4. Extra safety buffer (optional but recommended for heavy JS pages)
            // await new Promise(r => setTimeout(r, 2000));

            // 5. Now it's safe to get content
            const content = await page.content();
            await browser.close();
            return content;

        } catch (e) {
            // Ensure browser closes even if it crashes
            await browser.close(); 
            throw new Error(`Puppeteer Error: ${e.message}`);
        }
    } else {
        // ... (Keep your existing HTTP/Axios code here) ...
        console.log(`🌐 [FETCHER] Mode: HTTP (Axios). Requesting...`);
        try {
            const response = await axios.get(url, {
                maxBodyLength: Infinity,
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
                }
            });
            return response.data;
        } catch (e) {
            throw new Error(`Axios Error: ${e.message}`);
        }
    }
}

// --- Main Extract Function ---
async function extract() {
    console.log(`📥 [SCRAPER] Downloading HTML from ${FILE_URL}...`);

    const inputDir = path.dirname(INPUT_URL);
    if (!fs.existsSync(inputDir)) fs.mkdirSync(inputDir, { recursive: true });

    let htmlData;
    try {
        // Use the helper function based on FETCH_MODE
        htmlData = await fetchHtml(FILE_URL);
    } catch (e) {
        throw new Error(`Download Failed: ${e.message}`);
    }

    const $ = cheerio.load(htmlData);
    const tables = $('table');
    console.log(`🔎 Found ${tables.length} tables.`);
    
    const structuredTables = [];

    for (let i = 0; i < tables.length; i++) {
        const tableNode = $(tables[i]);
        
        // 1. Initial "Draft" Info
        let draftTitle = `Table ${i + 1}`;
        const titleNode = tableNode.prevAll('p.title-annex-1').first();
        if (titleNode.length > 0) draftTitle = titleNode.text().trim();

        console.log(`\n--- Processing Table ${i + 1}: "${draftTitle.substring(0, 30)}..." ---`);

        // 2. Physical Parsing
        const { draftHeaders } = resolvePhysicalStructure($, tableNode);
        
        // 3. Extract Sample Rows
        const allRows = tableNode.find('tr');
        const sampleRows = [];
        allRows.slice(0, 15).each((_, row) => {
            const rowTxt = $(row).text().replace(/\s+/g, ' ').trim().substring(0, 200); 
            if(rowTxt) sampleRows.push(rowTxt);
        });

        // 4. INVOKE DEEPSEEK
        console.log(`   🧠 Asking DeepSeek to refine metadata (Input: ${draftHeaders.length} headers)...`);
        
        let finalMetadata = { title: draftTitle, columns: draftHeaders, header_rows_detected: 1 };
        
        try {
            const prompt = `
            Analyze this HTML table structure.
            CONTEXT:
            - Draft Title: "${draftTitle}"
            - Draft Headers (Heuristic): ${JSON.stringify(draftHeaders)}
            - First 15 Raw Rows: ${sampleRows.join('\n')}
            
            TASK:
            1. Correct the Table Title.
            2. Determine the PRECISE list of column names (${draftHeaders.length} items).
            3. How many rows at the start are headers?
            `;

            finalMetadata = await extractor.invoke(prompt);
            console.log(`   ✨ AI Refined: "${finalMetadata.title}" | Header Rows: ${finalMetadata.header_rows_detected}`);
        } catch (err) {
            console.error(`   ⚠️ LLM Failed, using draft metadata: ${err.message}`);
        }

        // 5. PARSE DATA (With Anomaly Detection + Cursor Tracking)
        const grid = [];
        const anomalies = [];
        const expectedCols = finalMetadata.columns.length;

        allRows.each((rowIndex, rowElement) => {
            const rowNode = $(rowElement);
            const cells = rowNode.find('td, th');
            
            // --- ANOMALY DETECTION ---
            if (expectedCols > 1 && cells.length === 1) {
                const loneCell = $(cells[0]);
                const colspan = parseInt(loneCell.attr('colspan') || '1', 10);
                
                if (colspan >= expectedCols || colspan === 0) {
                    const anomalyText = loneCell.text().replace(/\s+/g, ' ').trim();
                    console.log(`   ⚠️ Detected anomaly row (index ${rowIndex}): "${anomalyText.substring(0, 40)}..."`);
                    anomalies.push({ rowIndex, text: anomalyText });
                    return; 
                }
            }

            // --- GRID POPULATION (Cursor Tracking) ---
            if (!grid[rowIndex]) grid[rowIndex] = [];

            let domCellIndex = 0;
            let gridColIndex = 0;
            const maxCols = Math.max(cells.length, expectedCols);

            while (domCellIndex < cells.length || gridColIndex < maxCols) {
                while (grid[rowIndex][gridColIndex] !== undefined) {
                    gridColIndex++;
                }
                if (domCellIndex >= cells.length) break;

                const cellNode = $(cells[domCellIndex]);
                const cellText = cellNode.text().replace(/\s+/g, ' ').trim();
                const rowspan = parseInt(cellNode.attr('rowspan')) || 1;
                const colspan = parseInt(cellNode.attr('colspan')) || 1;

                for (let r = 0; r < rowspan; r++) {
                    for (let c = 0; c < colspan; c++) {
                        const targetRow = rowIndex + r;
                        const targetCol = gridColIndex + c;
                        if (!grid[targetRow]) grid[targetRow] = [];
                        grid[targetRow][targetCol] = cellText;
                    }
                }
                domCellIndex++;
                gridColIndex += colspan;
            }
        });

        // 6. Convert Grid to Objects
        const cleanRows = [];
        
        for (let r = finalMetadata.header_rows_detected; r < grid.length; r++) {
            const rowArray = grid[r];
            if (!rowArray || rowArray.length === 0) continue; 

            const rowObj = {};
            let hasContent = false;

            finalMetadata.columns.forEach((colName, colIdx) => {
                const val = rowArray[colIdx] || "";
                rowObj[colName] = val;
                if (val) hasContent = true;
            });

            if (hasContent) cleanRows.push(rowObj);
        }

        if (cleanRows.length > 0) {
            structuredTables.push({
                metadata: {
                    id: i + 1,
                    title: finalMetadata.title,
                    columns: finalMetadata.columns,
                    rowCount: cleanRows.length,
                    anomaliesDetected: anomalies.length
                },
                anomalies: anomalies,
                data: cleanRows
            });
            console.log(`   ✅ Extracted ${cleanRows.length} rows. (Skipped ${anomalies.length} anomalies)`);
        }
    }

    // Save
    fs.writeFileSync(INPUT_URL, JSON.stringify(structuredTables, null, 2));
    console.log(`\n✨ Success! Saved ${structuredTables.length} tables to ${INPUT_URL}`);
}

export default async function run() {
    if (!FILE_URL || !process.env.DEEPSEEK_API_KEY) throw new Error("Missing FILE_URL or DEEPSEEK_API_KEY");
    try {
        await extract();
    } catch (e) {
        console.error("❌", e.message);
        throw e;
    }
}