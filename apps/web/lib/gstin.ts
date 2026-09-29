/**
 * Offline GSTIN validation - catches typos, partial numbers and placeholders
 * ("NA") without calling the GST portal. It cannot tell whether a
 * well-formed GSTIN is actually registered/active; that needs a GSP API.
 *
 * GSTIN layout (15 chars): SS PPPPPPPPPP E Z C
 *   SS  - state code (01-38, 97, 99)
 *   P.. - the holder's PAN (5 letters, 4 digits, 1 letter)
 *   E   - entity number for that PAN in that state (1-9, A-Z)
 *   Z   - always "Z" for regular taxpayers
 *   C   - checksum over the first 14 characters (mod 36)
 */

export type GstinStatus = 'valid' | 'warning' | 'invalid' | 'missing'

export interface GstinCheck {
  status: GstinStatus
  message: string
  normalized: string
  stateCode?: string
  stateName?: string
}

// GST state code -> name + the region codes SAP may store for it
const GST_STATES: Record<string, { name: string; regions: string[] }> = {
  '01': { name: 'Jammu & Kashmir', regions: ['JK'] },
  '02': { name: 'Himachal Pradesh', regions: ['HP'] },
  '03': { name: 'Punjab', regions: ['PB'] },
  '04': { name: 'Chandigarh', regions: ['CH'] },
  '05': { name: 'Uttarakhand', regions: ['UK', 'UT'] },
  '06': { name: 'Haryana', regions: ['HR'] },
  '07': { name: 'Delhi', regions: ['DL'] },
  '08': { name: 'Rajasthan', regions: ['RJ'] },
  '09': { name: 'Uttar Pradesh', regions: ['UP'] },
  '10': { name: 'Bihar', regions: ['BR'] },
  '11': { name: 'Sikkim', regions: ['SK'] },
  '12': { name: 'Arunachal Pradesh', regions: ['AR'] },
  '13': { name: 'Nagaland', regions: ['NL'] },
  '14': { name: 'Manipur', regions: ['MN'] },
  '15': { name: 'Mizoram', regions: ['MZ'] },
  '16': { name: 'Tripura', regions: ['TR'] },
  '17': { name: 'Meghalaya', regions: ['ML'] },
  '18': { name: 'Assam', regions: ['AS'] },
  '19': { name: 'West Bengal', regions: ['WB'] },
  '20': { name: 'Jharkhand', regions: ['JH'] },
  '21': { name: 'Odisha', regions: ['OR', 'OD'] },
  '22': { name: 'Chhattisgarh', regions: ['CG', 'CT'] },
  '23': { name: 'Madhya Pradesh', regions: ['MP'] },
  '24': { name: 'Gujarat', regions: ['GJ'] },
  '25': { name: 'Daman & Diu', regions: ['DD'] },
  '26': { name: 'Dadra & Nagar Haveli and Daman & Diu', regions: ['DN', 'DD'] },
  '27': { name: 'Maharashtra', regions: ['MH'] },
  '28': { name: 'Andhra Pradesh (old)', regions: ['AP'] },
  '29': { name: 'Karnataka', regions: ['KA'] },
  '30': { name: 'Goa', regions: ['GA'] },
  '31': { name: 'Lakshadweep', regions: ['LD'] },
  '32': { name: 'Kerala', regions: ['KL'] },
  '33': { name: 'Tamil Nadu', regions: ['TN'] },
  '34': { name: 'Puducherry', regions: ['PY'] },
  '35': { name: 'Andaman & Nicobar Islands', regions: ['AN'] },
  '36': { name: 'Telangana', regions: ['TS', 'TG'] },
  '37': { name: 'Andhra Pradesh', regions: ['AP'] },
  '38': { name: 'Ladakh', regions: ['LA'] },
  '97': { name: 'Other Territory', regions: [] },
  '99': { name: 'Centre Jurisdiction', regions: [] }
}

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function gstinChecksumChar(first14: string): string {
  let sum = 0
  for (let i = 0; i < 14; i++) {
    const product = CHARSET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2)
    sum += Math.floor(product / 36) + (product % 36)
  }
  return CHARSET[(36 - (sum % 36)) % 36]
}

/**
 * @param raw        the GSTIN as stored
 * @param region     optional address region (e.g. SAP "MH") - a mismatch
 *                   with the GSTIN's state code is flagged as a warning
 */
export function validateGstin(raw: string | null | undefined, region?: string | null): GstinCheck {
  const normalized = (raw || '').replace(/\s+/g, '').toUpperCase()

  if (!normalized) {
    return { status: 'missing', message: 'No GSTIN on record', normalized }
  }
  if (/^(NA|N\/A|NIL|NONE|NULL|0+|-+)$/.test(normalized)) {
    return { status: 'invalid', message: `"${raw}" is a placeholder, not a GSTIN`, normalized }
  }
  if (normalized.length !== 15) {
    return {
      status: 'invalid',
      message: `Incomplete - has ${normalized.length} characters, a GSTIN has 15`,
      normalized
    }
  }
  if (!/^[0-9A-Z]{15}$/.test(normalized)) {
    return { status: 'invalid', message: 'Contains characters not allowed in a GSTIN', normalized }
  }

  const stateCode = normalized.slice(0, 2)
  const state = GST_STATES[stateCode]
  if (!state) {
    return { status: 'invalid', message: `"${stateCode}" is not a valid GST state code`, normalized }
  }

  const pan = normalized.slice(2, 12)
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) {
    return { status: 'invalid', message: `Characters 3-12 ("${pan}") are not a valid PAN`, normalized, stateCode, stateName: state.name }
  }
  if (!/^[1-9A-Z]$/.test(normalized[12])) {
    return { status: 'invalid', message: 'Character 13 (entity number) cannot be 0', normalized, stateCode, stateName: state.name }
  }
  if (normalized[13] !== 'Z') {
    return { status: 'invalid', message: `Character 14 should be "Z", found "${normalized[13]}"`, normalized, stateCode, stateName: state.name }
  }

  const expected = gstinChecksumChar(normalized.slice(0, 14))
  if (normalized[14] !== expected) {
    return {
      status: 'invalid',
      message: 'Checksum does not match - likely a typo in one of the characters',
      normalized,
      stateCode,
      stateName: state.name
    }
  }

  const regionCode = (region || '').trim().toUpperCase()
  if (regionCode && state.regions.length > 0 && !state.regions.includes(regionCode)) {
    const addressState = Object.values(GST_STATES).find((s) => s.regions.includes(regionCode))
    if (addressState) {
      return {
        status: 'warning',
        message: `GSTIN is registered in ${state.name}, but the vendor's address is in ${addressState.name}`,
        normalized,
        stateCode,
        stateName: state.name
      }
    }
  }

  return { status: 'valid', message: `Valid format - ${state.name}`, normalized, stateCode, stateName: state.name }
}
