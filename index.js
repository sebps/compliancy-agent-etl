import path from 'path';
import { program } from 'commander';
import { pathToFileURL } from 'url';
import { fileURLToPath } from 'url';
import { extract, transform, load } from "#commands"

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * ETL CLI index
 * Usage:
 *   node index.js <command> [--flags]
 * Commands:
 *   extract    Run extract step
 *   transform  Run transform step
 *   load       Run load step
 *   process    Run extract -> transform -> load in sequence
 */

const findCommand = async (name) => {
    switch(name) {
        case "extract":
            return extract;
        case "transform":
            return transform;
        case "load":
            return load;

        // const candidates = [
        //     path.join(__dirname, `${name}.js`),
        //     path.join(__dirname, 'commands', `${name}.js`)
        // ];
        // for (const p of candidates) {
        //     try {
        //         const cmd = await import(pathToFileURL(p).href);
        //         return cmd;
        //     } catch (err) {
        //         // ignore and try next candidate
        //     }
        // }
        // return null;
    }
};

async function runCommand(name, argv = []) {
    const cmd = await findCommand(name);
    if (!cmd) {
        throw new Error(`Command module not found: ${name} (expected ./${name}.js or ./commands/${name}.js)`);
    }
    const fn = (typeof cmd === 'function') ? cmd : (cmd && cmd.default) || cmd.run || cmd;
    if (typeof fn !== 'function') {
        throw new Error(`Command module "${name}" does not export a runnable function.`);
    }
    return Promise.resolve(fn(argv));
}

async function runPipeline(options) {
    console.log('Starting ETL run...');
    await runCommand('extract', options).catch(err => { throw new Error(`extract failed: ${err.message}`); });
    await runCommand('transform', options).catch(err => { throw new Error(`transform failed: ${err.message}`); });
    await runCommand('load', options).catch(err => { throw new Error(`load failed: ${err.message}`); });
    console.log('ETL run completed.');
}

program
    .command('extract')
    .description('Run extract step')
    .action(async (options) => {
        try {
            await runCommand('extract', options);
        } catch (err) {
            console.error('Error:', err.message);
            process.exit(1);
        }
    });

program
    .command('transform')
    .description('Run transform step')
    .action(async (options) => {
        try {
            await runCommand('transform', options);
        } catch (err) {
            console.error('Error:', err.message);
            process.exit(1);
        }
    });

program
    .command('load')
    .description('Run load step')
    .action(async (options) => {
        try {
            await runCommand('load', options);
        } catch (err) {
            console.error('Error:', err.message);
            process.exit(1);
        }
    });

program
    .command('process')
    .description('Run extract -> transform -> load in sequence')
    .action(async (options) => {
        try {
            await runPipeline(options);
        } catch (err) {
            console.error('Error:', err.message);
            process.exit(1);
        }
    });

program.parse(process.argv);
