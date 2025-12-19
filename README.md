# ETL
CLI-based component to target a specific web page, extract all of its tables using rag for metadata, transform the extracted data using rag for both validation and formatting and load the final consolidated data into a search engine ( local json in this project ).

## Environment
Define the following variables in a .env file

| Variable | Description | Value | Default Value |
|---|---|---|---|
| `FILE_URL` | Target web page URL | `https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:02009R1223-20190813` | `""` |
| `FETCH_MODE` | Browser or API-based fetching method | `browser` or `headless` | `browser` |
| `INPUT_URL` | Path to input data file | `your data lake path` | `./storage/input/data.json` |
| `OUTPUT_URL` | Path to output data file | `your structured data path` | `./storage/output/data.ndjson` |
| `DATA_URL` | Path to consolidated data file | `your search engine data path` | `./storage/data/data.ndjson` |
| `DEEPSEEK_API_KEY` | API key for DeepSeek service | `YOUR_API_KEY` | `""` |

## Extract
CLI command to fetch the raw website data and store it in the data lake as json collections 
`npm run extract`

Note : Pay attention to llm consumption

## Transform
CLI command to transform the json collection into a structured and uniform target data collection 
`npm run transform`

Note : Pay attention to llm consumption

## Load
CLI command to load the structured data into a target knowledge database
`npm run load`

## Process
CLI command to run the full process 
`npm run process`

Note : Pay attention to llm consumption