import path from 'node:path';
import { fileURLToPath } from 'node:url';

// src/*.ts and the emitted dist/*.js are both one level below the package root.
// The override lets tests (or an embedding host) isolate mutable tracker data
// from the installed plugin directory.
export const DATA_DIR = process.env.DSH_PR_TRACKER_DATA_DIR ? path.resolve(process.env.DSH_PR_TRACKER_DATA_DIR) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
export const STATE_FILE = path.join(DATA_DIR, 'state.json');
export const DB_FILE = path.join(DATA_DIR, 'pr-tracker.db');
export const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
export const API_PATH = '/pr-tracker/api';
