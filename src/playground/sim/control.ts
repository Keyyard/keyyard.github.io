/** Out-of-frame requests to the running GameLoop (e.g. from the pause menu). */
export const simRequests = { restart: false };

/** Ask GameLoop to put the player and bike back at their spawn on the next frame. */
export function requestRestart() {
  simRequests.restart = true;
}
