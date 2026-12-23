// Bundles the e2e test pages (SfuCall, tile layout, mesh) for the browser tests.
const path = require('path')
module.exports = {
  // Minified like the real bundles (npm run production): a minifier bug that
  // breaks livekit-client must fail these tests.
  mode: 'production',
  devtool: false,
  entry: {
    harness: path.resolve(__dirname, 'harness.ts'),
    'layout-harness': path.resolve(__dirname, 'layout-harness.ts'),
    'mesh-harness': path.resolve(__dirname, 'mesh-harness.ts'),
  },
  output: { path: path.resolve(__dirname, 'out'), filename: '[name].js', chunkFilename: 'chunks/[name].js' },
  resolve: { extensions: ['.ts', '.js'] },
  module: {
    rules: [{
      test: /\.ts$/,
      loader: 'ts-loader',
      options: { transpileOnly: true, configFile: path.resolve(__dirname, '../tsconfig.json') },
    }],
  },
}
