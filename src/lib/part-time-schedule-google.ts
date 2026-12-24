/**
 * Read-only Google Sheets access for the part-time work schedule.
 * Never writes to the spreadsheet.
 */
import fs from 'fs';
import { importPKCS8, SignJWT } from 'jose';
import {
  PART_TIME_SCHEDULE_SHEET_GID,
  PART_TIME_SCHEDULE_SHEET_NAME,
  PART_TIME_SCHEDULE_SPREADSHEET_ID,
  attachSheetLayout,
  parseCsv,
  parseScheduleGrid,
  parseSheetsGridPayload,
  type ScheduleGrid,
  type ScheduleSheetLayout,
  type SheetsGridPayload,
} from './part-time-schedule';

const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export class ScheduleSheetError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = 'ScheduleSheetError';
    this.status = status;
  }
}

interface ServiceAccount {
  email: string;
  privateKey: string;
}

function spreadsheetId(): string {
  return process.env.PART_TIME_SCHEDULE_SPREADSHEET_ID?.trim() || PART_TIME_SCHEDULE_SPREADSHEET_ID;
}

function sheetGid(): number {
  const raw = Number(process.env.PART_TIME_SCHEDULE_SHEET_GID);
  return Number.isFinite(raw) && raw > 0 ? raw : PART_TIME_SCHEDULE_SHEET_GID;
}

function normalizePrivateKey(value: string): string {
  return value.replace(/\\n/g, '\n').trim();
}

export function readServiceAccount(): ServiceAccount | null {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (json) {
    try {
      const parsed = JSON.parse(json) as { client_email?: string; private_key?: string };
      if (parsed.client_email && parsed.private_key) {
        return { email: parsed.client_email, privateKey: normalizePrivateKey(parsed.private_key) };
      }
    } catch {
      throw new ScheduleSheetError('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON', 500);
    }
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const privateKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.trim();
  if (email && privateKey) {
    return { email, privateKey: normalizePrivateKey(privateKey) };
  }
  return null;
}

export function googleSheetsConfigured(): boolean {
  try {
    return Boolean(readServiceAccount() || process.env.GOOGLE_SHEETS_API_KEY?.trim());
  } catch {
    return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim());
  }
}

async function serviceAccountToken(account: ServiceAccount): Promise<string> {
  const key = await importPKCS8(account.privateKey, 'RS256');
  const assertion = await new SignJWT({ scope: SHEETS_SCOPE })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(account.email)
    .setAudience(TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new ScheduleSheetError(data.error || 'Google service-account token request failed', 502);
  }
  return data.access_token;
}

async function sheetsGet(path: string, accessToken: string | null): Promise<unknown> {
  const apiKey = process.env.GOOGLE_SHEETS_API_KEY?.trim();
  const url = new URL(`https://sheets.googleapis.com/v4/${path}`);
  if (!accessToken && apiKey) url.searchParams.set('key', apiKey);
  const res = await fetch(url, {
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { error?: { message?: string } })?.error?.message ||
      `Google Sheets request failed (${res.status})`;
    throw new ScheduleSheetError(message, res.status === 403 || res.status === 404 ? 502 : 502);
  }
  return data;
}

async function resolveSheetTitle(accessToken: string | null): Promise<string> {
  const id = spreadsheetId();
  const gid = sheetGid();
  const meta = (await sheetsGet(
    `spreadsheets/${encodeURIComponent(id)}?fields=sheets.properties(sheetId,title)`,
    accessToken,
  )) as { sheets?: { properties?: { sheetId?: number; title?: string } }[] };
  const match = meta.sheets?.find((sheet) => sheet.properties?.sheetId === gid);
  return match?.properties?.title || PART_TIME_SCHEDULE_SHEET_NAME;
}

async function fetchViaSheetsApi(): Promise<ScheduleGrid> {
  const account = readServiceAccount();
  const apiKey = process.env.GOOGLE_SHEETS_API_KEY?.trim();
  if (!account && !apiKey) {
    throw new ScheduleSheetError('Google Sheets credentials are not configured', 503);
  }
  const token = account ? await serviceAccountToken(account) : null;
  const title = await resolveSheetTitle(token);
  const range = encodeURIComponent(`'${title.replace(/'/g, "''")}'!A:J`);
  const fields = encodeURIComponent(
    'sheets(merges,data(rowData(values(formattedValue,textFormatRuns,effectiveFormat(backgroundColor,textFormat))),rowMetadata(hiddenByUser,pixelSize),columnMetadata(hiddenByUser,pixelSize)))',
  );
  const data = (await sheetsGet(
    `spreadsheets/${encodeURIComponent(spreadsheetId())}?includeGridData=true&ranges=${range}&fields=${fields}`,
    token,
  )) as { sheets?: SheetsGridPayload[] };
  const sheet = data.sheets?.[0];
  if (!sheet) throw new ScheduleSheetError('Google Sheets returned no grid data', 502);
  return parseSheetsGridPayload(sheet);
}

async function fetchViaPublicCsv(): Promise<ScheduleGrid> {
  const url =
    `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId())}` +
    `/export?format=csv&gid=${sheetGid()}`;
  const res = await fetch(url, { redirect: 'follow' });
  const text = await res.text();
  if (!res.ok || text.trim().startsWith('<')) {
    throw new ScheduleSheetError('The part-time schedule sheet is not publicly readable', 503);
  }
  return parseScheduleGrid(parseCsv(text));
}

let cache: { at: number; grid: ScheduleGrid } | null = null;
const CACHE_MS = 60_000;

export async function fetchLiveScheduleGrid(): Promise<ScheduleGrid> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.grid;

  const errors: string[] = [];
  if (googleSheetsConfigured()) {
    try {
      const grid = await fetchViaSheetsApi();
      cache = { at: Date.now(), grid };
      return grid;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Sheets API failed');
    }
  }

  try {
    const grid = await fetchViaPublicCsv();
    cache = { at: Date.now(), grid };
    return grid;
  } catch (err) {
    errors.push(err instanceof Error ? err.message : 'Public CSV export failed');
  }

  const localGrid = process.env.PART_TIME_SCHEDULE_GRID_PATH?.trim();
  const localCsv = process.env.PART_TIME_SCHEDULE_CSV_PATH?.trim();
  if (localGrid || localCsv) {
    try {
      let grid = localCsv
        ? parseScheduleGrid(parseCsv(fs.readFileSync(localCsv, 'utf8')))
        : parseScheduleGrid([]);
      if (localGrid) {
        const layout = JSON.parse(fs.readFileSync(localGrid, 'utf8')) as ScheduleSheetLayout;
        if (!localCsv && layout.table?.length) {
          grid = parseScheduleGrid(layout.table.map((row) => row.map((cell) => cell.text)));
        }
        grid = attachSheetLayout(grid, layout);
      }
      cache = { at: Date.now(), grid };
      return grid;
    } catch (err) {
      errors.push(err instanceof Error ? err.message : 'Local schedule file read failed');
    }
  }

  const hint = googleSheetsConfigured()
    ? errors.join('; ')
    : 'Set GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) and share the sheet with that service account as Viewer. The app only reads the sheet.';
  throw new ScheduleSheetError(hint, 503);
}

export function clearScheduleGridCache(): void {
  cache = null;
}
