/**
 * The accessible name a page control is known by, as a recorded click names
 * it ("Simulations"). An agent's report may write the control the way the
 * browser's snapshot lists it, its role first (`link "Simulations"`): the
 * role is taken off and the quoted name kept. Anything else is the name
 * itself. Names are compared exactly after this, so another control with
 * another name never reads as this one.
 */
export function accessibleName(control: string): string {
  return /^[a-z]+(?:[ -][a-z]+)* "(.+)"$/.exec(control)?.[1] ?? control;
}
