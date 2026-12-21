const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// The photo metadata stripper is one file, used by the server (which deploys only what is in
// supabase/functions) and by the app before upload (FT-024).
config.watchFolders.push(path.resolve(__dirname, '../../supabase/functions/_shared'));

module.exports = config;
