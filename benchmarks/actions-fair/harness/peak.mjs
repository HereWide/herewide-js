// Preloaded into a server process with --import when its memory is measured: a few times a second it writes that process's resident size and its peak since start (maxRSS: PeakWorkingSetSize on Windows) to a file. Identical for all five.
import { writeFileSync } from 'node:fs';
const file = process.env.PEAK_FILE;
if (file) setInterval(() => { try { writeFileSync(file, JSON.stringify({ rss: process.memoryUsage.rss(), peak: process.resourceUsage().maxRSS })); } catch {} }, 250).unref();
