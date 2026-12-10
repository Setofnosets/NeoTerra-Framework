/**
 * Which agents may run, given the connection profiles the player set.
 *
 * Agents are meant to run on a fast, non-thinking connection profile. The
 * critical path (State Tracker, and anything the turn needs) falls back to
 * the main connection when no profile is set. The optional agents below are
 * slow nice-to-haves: they stay off until a profile is set for them or as
 * the shared agent default, so nothing slow runs unless the player chose it.
 */

export const OPTIONAL_AGENT_IDS = Object.freeze(['lore', 'auditor', 'newspaper', 'sceneDescriber']);

function text(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/** The profile an agent uses: its own, else the shared agent default. */
export function agentProfileId(settings, agentId) {
    return text(settings?.agents?.[agentId]?.connectionProfileId)
        || text(settings?.agentDefaults?.connectionProfileId);
}

export function isOptionalAgent(agentId) {
    return OPTIONAL_AGENT_IDS.includes(agentId);
}

/** True when an optional agent is held back only because no profile is set. */
export function isAgentWaitingForProfile(settings, agentId) {
    return isOptionalAgent(agentId)
        // Explicit flag (on in the shipped defaults): partial settings
        // objects that never carried it keep the old behaviour.
        && settings?.agentDefaults?.optionalNeedProfile === true
        && settings?.agents?.[agentId]?.enabled !== false
        && agentProfileId(settings, agentId) === '';
}

/** The single enable check agents use: the toggle plus the profile rule. */
export function isAgentEnabled(settings, agentId) {
    if (settings?.agents?.[agentId]?.enabled === false) {
        return false;
    }
    return !isAgentWaitingForProfile(settings, agentId);
}

/** For the one-time notice: which optional agents are waiting for a profile. */
export function describeAgentProfiles(settings) {
    const waiting = OPTIONAL_AGENT_IDS.filter((id) => isAgentWaitingForProfile(settings, id));
    return {
        defaultProfileId: text(settings?.agentDefaults?.connectionProfileId),
        waiting,
    };
}
