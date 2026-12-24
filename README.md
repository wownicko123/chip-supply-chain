# Chip supply chain

[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/nickgardnei)

A page that follows the semiconductor supply chain through time, built only from public data:
https://wownicko123.github.io/chip-supply-chain/

It shows where polysilicon, silicon wafers, chip-making equipment and finished chips travel between
countries, where chip plants are and how many wafers they make, how sales and stock move tier by
tier (sell-in against sell-through), TSMC month by month, the split between AI and everything
else, memory by type, freight by rail, road, air and sea, and prices from the factory gate to the
shop. A scorecard at the top answers ten questions about the cycle and changes as the page plays.

It has a second tab, the live globe (`docs/eye.html`): a full-screen globe showing where chip
demand is rising and falling by country (chip imports) and by market segment (listed companies'
sales, data-centre builders' spending, car sales), with plants, trade lanes, a timeline, and live
earthquakes, storms and weather near plant clusters.

## How it is put together

- `docs/` is the site, served by GitHub Pages from the `main` branch. No build step.
  - `docs/js/app.js` reads the data files, runs the player and scorecard and draws the charts (Plotly).
  - `docs/js/globe.js` draws the night-time globe (globe.gl); `docs/js/lanes.js` draws the flat
    "shipping lanes" map on a canvas. Both take the same description of a year's flows.
  - `docs/data/*.json` are the data files. They are rebuilt by the pipeline, not edited by hand.
- `docs/eye.html`, `docs/js/eye.js` and `docs/css/eye.css` are the live globe. `pipeline/fetch_eye.py` writes its two
  extra data files (`imports.json`, `demand.json`); `.github/workflows/eye.yml` runs it alone.
  `pipeline/fetch_risk.py` writes `risk.json` (cameras, water, power, materials, chokepoints, export controls);
  `.github/workflows/risk.yml` runs it every day.
- `pipeline/fetch.py` fetches every source and writes the data files. Each source is fetched on its
  own; if one fails, last week's file is kept and the failure is printed in the log.
- `.github/workflows/refresh.yml` runs the pipeline every Monday and commits any change.
  It can also be started by hand from the Actions tab.

To run the pipeline yourself:

```
pip install -r pipeline/requirements.txt
SEC_CONTACT="Your Name you@example.com" python pipeline/fetch.py --out docs/data
python pipeline/fetch.py --only flows      # one source at a time: companies, taiwan, macro, flows, fabs
```

The SEC asks automated readers to identify themselves, so company filings are fetched only when
`SEC_CONTACT` is set. In this repository it is stored as an Actions secret and is sent only to the SEC.

## Sources

| What | Source | How often |
| --- | --- | --- |
| Quarterly sales, cost of sales and inventory of US-listed companies | SEC EDGAR company facts | Quarterly |
| Monthly sales and quarterly accounts of Taiwan-listed companies | Taiwan Stock Exchange and Taipei Exchange disclosures, read through FinMind and checked against the exchanges' own latest-month files | Monthly, quarterly |
| Chip production, capacity use, orders, inventories, prices, freight | FRED (Federal Reserve Board, Census Bureau, Bureau of Labor Statistics, Bureau of Transportation Statistics, Cass, Philadelphia Fed) | Monthly |
| Chip sales by region | World Semiconductor Trade Statistics, Historical Billings Report | Monthly |
| Supply chain pressure | Federal Reserve Bank of New York | Monthly |
| Trade between countries in polysilicon (HS 280461), silicon wafers (3818), chip-making equipment (8486) and chips (8542) | UN Comtrade | Yearly |
| Chip plants | Wikipedia's list of semiconductor fabrication plants (CC BY-SA), placed with GeoNames (CC BY) | As edited |
| Chip imports by country, yearly and monthly (HS 8542) | UN Comtrade, as reported by each importing country | Yearly, monthly |
| Spending on property and equipment by data-centre builders | SEC EDGAR company facts | Quarterly |
| New car registrations and sales | OECD; FRED (US Bureau of Economic Analysis) for the United States | Monthly |
| Earthquakes, storms and other natural events, weather at plant clusters (live globe only, fetched in the browser) | USGS, NASA EONET, GDACS, Open-Meteo | Live |
| Public traffic and port cameras near chip sites (live globe) | Singapore LTA, Caltrans, Oregon TripCheck, City of Austin, Hong Kong Transport Department, Taiwan Freeway Bureau (list from an archived copy; may not load outside Taiwan) | Live pictures; list daily |
| Taiwan reservoir levels; Lake Mead, Lake Powell, Lake Travis and county drought shares; Taiwan's power reserve | Taiwan Water Resources Agency, US Bureau of Reclamation and others named in the file, Taipower | Daily |
| Who produces helium, gallium, tungsten and other chip materials, and their prices | USGS Mineral Commodity Summaries 2026 data release | Yearly |
| Imports of those materials' customs groups by chip-making countries | UN Comtrade | Yearly |
| Shipping chokepoints and export controls | A short register compiled from public record, each row with its source; check the source before relying on a date | As edited |
| Music | Atlisso, Hold You (Wave Phonk); SAGE x stxrless, Saturn | Licensed to the site owner |

The night-time Earth image is from NASA Earth Observatory. The globe is drawn with globe.gl and the
charts with Plotly.js (both MIT).

## What it does not show

- True sell-through, lead times and contract prices are sold by private data firms and are not
  here. Distributors' and device makers' reported sales stand in for sell-through.
- Samsung, SK hynix and other companies that do not file quarterly figures with the SEC or the
  Taiwan exchanges are missing from the company charts.
- Trade figures are yearly and country to country. Nobody publishes individual shipments of chips,
  so the lanes on the map join exporter and importer; they are not routes. A country that has not
  yet reported a year is estimated from what its partners report importing, and marked.
- Freight, orders and price series are for the United States, and the freight series cover all
  goods, not chips alone.
- The plant list is kept by volunteers. It misses some plants, and plants are placed at their
  town, not their exact site.
- The scorecard's answers are rules of thumb, set out under each tile. They describe the figures
  and do not prove cause.
