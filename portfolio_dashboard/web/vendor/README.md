Third-party files served locally, so the dashboard makes no outside requests to draw itself.

- `plotly.min.js`: plotly.js 2.35.2 (MIT), custom bundle with only the chart types used here: scatter, bar, histogram,
  heatmap, choropleth, waterfall. A new chart type has to be registered in the entry file and rebuilt with esbuild:
  `const P = require('plotly.js/lib/core'); P.register([require('plotly.js/lib/bar'), …]); module.exports = P;`
  (`--bundle --minify --format=iife --global-name=Plotly --define:global=window`, aliases buffer=buffer, stream=stream-browserify)
- `world_110m.json`: world map outlines from the same package.
- `archivo.woff2`: Archivo variable font, latin (SIL Open Font License 1.1).

Licence texts: `LICENSE-plotly.txt`, `OFL-archivo.txt`.
