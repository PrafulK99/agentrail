/**
 * A part of scoring was not asked because the setting its provider needs is
 * not set. The scan reads our own words; this, naming the setting, is logged
 * and reported, because only a person setting it can fix it.
 */
export class ReadinessSettingNotSetError extends Error {
  override readonly name = 'ReadinessSettingNotSetError';

  constructor(
    /** What scoring was doing, in its own words ("Asking Clef a question"). */
    doing: string,
    readonly setting: string,
  ) {
    super(`${doing} failed: ${setting} is not set`);
  }
}
