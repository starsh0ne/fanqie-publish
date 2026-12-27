/* Thin CLI runner: one chapter file path in, whole chapter directory extracted. */
/* All Chinese text stays in i18n.zh.json; the chapter directory stays in UTF-8 config.json. */
import { runExtract } from './preflight.mjs';

runExtract();
