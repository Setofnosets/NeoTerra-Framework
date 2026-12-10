/**
 * Live smoke playthrough: drives the real chat through the Foundation loop
 * (dialogue → travel → swipe → edit → delete → encounter) and checks the world state after
 * each step. It is the regression gate before a phase is called done.
 *
 * Everything that touches SillyTavern comes in through `hooks`, so the runner
 * itself is plain logic and is unit-tested with fakes.
 *
 * hooks = {
 *   getChat(): message[]                 live ctx.chat
 *   getState(): WorldState | null        current world state
 *   send(text): void                     type and send a player line
 *   travel(to): Promise<{ok}>            the map's travel path
 *   neighbours(): Promise<string[]>      locations reachable from here
 *   swipe(): void                        swipe the last reply (new generation)
 *   encounter(): model                   the attempt card model: context, chips,
 *                                        and the encounter key (optional)
 *   encounterAction(id): Promise         click a chip: Talk / Avoid / Engage weigh
 *                                        and commit an attempt (optional)
 *   edit(index, text): Promise<void>     edit a message and emit MESSAGE_EDITED
 *   deleteLast(count): Promise<void>     delete the last N messages
 *   isSettled(): boolean                 no generation running, no world work,
 *                                        and the last reply's turn processed
 *   sleep(ms): Promise<void>
 * }
 */

export const SMOKE_DIALOGUE = '"Tell me what you have seen tonight." I wait for the answer.';
const LEAK_PATTERN = /(^|\n)\s*(neo terra:|location changed:|\[neoterra)/i;

function lastReply(chat) {
    for (let index = chat.length - 1; index >= 0; index -= 1) {
        if (chat[index]?.is_user !== true) {
            return { index, message: chat[index] };
        }
    }
    return { index: -1, message: null };
}

function summary(state) {
    return {
        location: state?.scene?.locationId ?? null,
        turn: state?.meta?.turn ?? null,
        storyTurn: state?.meta?.storyTurn ?? null,
        timeOfDay: state?.meta?.timeOfDay ?? null,
        minutesBank: state?.flags?.clock?.minutesBank ?? 0,
    };
}

/**
 * Wait until a new reply exists past `afterLength` and the world has settled.
 * Returns false on timeout.
 */
export async function waitForReply(hooks, { afterLength, timeoutMs = 240000, pollMs = 500, settleMs = 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let settledSince = null;
    while (Date.now() < deadline) {
        const chat = hooks.getChat() ?? [];
        const last = chat[chat.length - 1];
        const ready = chat.length > afterLength && last && last.is_user !== true && hooks.isSettled();
        if (ready) {
            settledSince ??= Date.now();
            if (Date.now() - settledSince >= settleMs) {
                return true;
            }
        } else {
            settledSince = null;
        }
        await hooks.sleep(pollMs);
    }
    return false;
}

/** Wait until the world has settled without requiring a new message. */
async function waitSettled(hooks, { timeoutMs = 240000, pollMs = 500, settleMs = 1000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let settledSince = null;
    while (Date.now() < deadline) {
        if (hooks.isSettled()) {
            settledSince ??= Date.now();
            if (Date.now() - settledSince >= settleMs) {
                return true;
            }
        } else {
            settledSince = null;
        }
        await hooks.sleep(pollMs);
    }
    return false;
}

/**
 * Run the playthrough. Each step reports { step, ok, detail, skipped? }.
 * A failed step stops the run: later steps assume the earlier state.
 */
export async function runSmoke(hooks, { timeoutMs = 240000, settleMs = 1000, pollMs = 500, log = () => {}, keep = false } = {}) {
    const steps = [];
    const record = (step, ok, detail = {}, extra = {}) => {
        const entry = { step, ok, detail, ...extra };
        steps.push(entry);
        log(entry);
        return ok;
    };
    const finish = () => ({ ok: steps.every((entry) => entry.ok), steps });
    const wait = { timeoutMs, settleMs, pollMs };
    const startInfo = { length: null, turn: null };
    try {
        await runSteps(hooks, wait, record, finish, startInfo);
    } finally {
        if (!keep && startInfo.length !== null) {
            await cleanup(hooks, record, startInfo);
        }
    }
    return finish();
}

/** Delete everything the run added and check the world is back where it began. */
async function cleanup(hooks, record, { length, turn }) {
    try {
        const extra = hooks.getChat().length - length;
        if (extra > 0) {
            await hooks.deleteLast(extra);
            await hooks.sleep(500);
        }
        const after = summary(hooks.getState());
        const ok = hooks.getChat().length === length && after.turn === turn;
        record('cleanup', ok, { removed: Math.max(extra, 0), expectedTurn: turn, after });
    } catch (error) {
        record('cleanup', false, { reason: String(error?.message ?? error) });
    }
}

async function runSteps(hooks, wait, record, finish, startInfo) {

    // 0. A world exists and is settled.
    const start = hooks.getState();
    if (!record('world', Boolean(start?.scene?.locationId), summary(start))) {
        return finish();
    }
    if (!(await waitSettled(hooks, wait))) {
        record('settle', false, { reason: 'timeout before start' });
        return finish();
    }
    startInfo.length = hooks.getChat().length;
    startInfo.turn = summary(hooks.getState()).turn;

    // 1. Dialogue: costs story minutes, not a whole slot, and leaves a delta.
    const beforeDialogue = summary(hooks.getState());
    let length = hooks.getChat().length;
    hooks.send(SMOKE_DIALOGUE);
    if (!(await waitForReply(hooks, { afterLength: length + 1, ...wait }))) {
        record('dialogue', false, { reason: 'no reply' });
        return finish();
    }
    const afterDialogue = summary(hooks.getState());
    const dialogueReply = lastReply(hooks.getChat());
    const dialogueOk = afterDialogue.turn === beforeDialogue.turn + 1
        && afterDialogue.timeOfDay === beforeDialogue.timeOfDay
        && Boolean(dialogueReply.message?.extra?.neoterra?.delta)
        && !LEAK_PATTERN.test(dialogueReply.message?.mes ?? '');
    if (!record('dialogue', dialogueOk, { before: beforeDialogue, after: afterDialogue })) {
        return finish();
    }

    // 2. Travel: one action line, the Director narrates the arrival.
    const targets = await hooks.neighbours();
    const target = targets?.[0] ?? null;
    if (!target) {
        record('travel', false, { reason: 'no reachable location' });
        return finish();
    }
    const beforeTravel = summary(hooks.getState());
    length = hooks.getChat().length;
    const travelled = await hooks.travel(target);
    if (!travelled?.ok) {
        record('travel', false, { reason: 'travel rejected', target, travelled });
        return finish();
    }
    if (!(await waitForReply(hooks, { afterLength: length + 1, ...wait }))) {
        record('travel', false, { reason: 'no arrival narration', target });
        return finish();
    }
    const chatAfterTravel = hooks.getChat();
    const actionLine = chatAfterTravel[length];
    const arrival = lastReply(chatAfterTravel);
    const afterTravel = summary(hooks.getState());
    const travelOk = afterTravel.location === target
        && actionLine?.is_user === true
        && (actionLine?.extra?.neoterra?.action?.directives?.length ?? 0) > 0
        && arrival.index === length + 1
        && !LEAK_PATTERN.test(arrival.message?.mes ?? '');
    if (!record('travel', travelOk, { target, before: beforeTravel, after: afterTravel, messages: chatAfterTravel.length - length })) {
        return finish();
    }

    // 3. Swipe: the reply's changes roll back and the new swipe runs once.
    const swipeLength = hooks.getChat().length;
    const swipesBefore = hooks.getChat()[swipeLength - 1]?.swipes?.length ?? 1;
    hooks.swipe();
    await hooks.sleep(1000);
    if (!(await waitForReply(hooks, { afterLength: swipeLength - 1, ...wait }))) {
        record('swipe', false, { reason: 'no swipe generation' });
        return finish();
    }
    const afterSwipe = summary(hooks.getState());
    const swiped = hooks.getChat()[swipeLength - 1];
    const swipeOk = (swiped?.swipes?.length ?? 1) > swipesBefore
        && afterSwipe.location === target
        && afterSwipe.turn === afterTravel.turn
        && (swiped?.extra?.neoterra?.delta?.swipe ?? -1) === (swiped?.swipe_id ?? 0);
    if (!record('swipe', swipeOk, { before: afterTravel, after: afterSwipe })) {
        return finish();
    }

    // 4. Edit: the edited reply is reverted and read again; one turn, not two.
    const editIndex = hooks.getChat().length - 1;
    const editedText = `${hooks.getChat()[editIndex]?.mes ?? ''}\n\nA siren passes far below.`;
    await hooks.edit(editIndex, editedText);
    await hooks.sleep(500);
    if (!(await waitSettled(hooks, wait))) {
        record('edit', false, { reason: 'timeout' });
        return finish();
    }
    const afterEdit = summary(hooks.getState());
    const editOk = afterEdit.turn === afterSwipe.turn && afterEdit.location === target;
    if (!record('edit', editOk, { before: afterSwipe, after: afterEdit })) {
        return finish();
    }

    // 5. Delete the arrival and its action line: the trip is undone.
    await hooks.deleteLast(2);
    await hooks.sleep(500);
    const afterDelete = summary(hooks.getState());
    const deleteOk = afterDelete.location === beforeTravel.location
        && afterDelete.turn === beforeTravel.turn
        && afterDelete.minutesBank === beforeTravel.minutesBank;
    if (!record('delete', deleteOk, { expected: beforeTravel, after: afterDelete })) {
        return finish();
    }

    // 6. Encounter: one Talk / Avoid attempt (weighed, then committed) rolls on
    //    its own action line, the Director narrates the outcome, and deleting
    //    the line undoes it.
    await runEncounterStep(hooks, wait, record);
    return finish();
}

const CHECK_OUTCOMES = new Set(['success', 'cost', 'failure']);

/**
 * Which attempt the smoke run tries on the scene's encounter: the Talk chip
 * first, then Avoid, whichever is still open. Reads the attempt card model. Pure.
 *
 * @returns {{ approach: 'talk'|'avoid'|null, reason?: string }}
 */
export function pickEncounterApproach(model) {
    if (!model?.visible || model.context === 'scene') {
        return { approach: null, reason: 'no encounter in the scene' };
    }
    if (model.context === 'fight') {
        return { approach: null, reason: 'a fight is running; the smoke run only tries an encounter before one' };
    }
    const chips = Array.isArray(model.chips) ? model.chips : [];
    for (const id of ['talk', 'avoid']) {
        const chip = chips.find((entry) => entry?.id === id);
        if (chip && chip.enabled !== false) {
            return { approach: id };
        }
    }
    return { approach: null, reason: 'Talk and Avoid were already tried on this encounter' };
}

/**
 * Judge the chat after one encounter check. `length` is the chat length
 * before the check. Pure.
 */
export function judgeEncounterCheck({ chat = [], state = null, length = 0, approach, encounterKey = null } = {}) {
    const actionLine = chat[length] ?? null;
    const action = actionLine?.extra?.neoterra?.action ?? null;
    const check = actionLine?.extra?.neoterra?.check ?? null;
    const reply = lastReply(chat);
    const key = encounterKey ?? check?.key ?? null;
    const stored = key ? state?.flags?.encounter?.checks?.[key]?.[approach] ?? null : null;
    const problems = [];
    if (actionLine?.is_user !== true || !action) problems.push('no action line');
    if ((action?.directives?.length ?? 0) === 0) problems.push('no outcome directive on the action line');
    if (!check) problems.push('no roll recorded on the action line');
    if (check && check.approach !== approach) problems.push(`roll is for ${check.approach}, not ${approach}`);
    if (check && !(Number.isInteger(check.roll) && check.roll >= 1 && check.roll <= 100)) problems.push('roll out of range');
    if (check && !CHECK_OUTCOMES.has(check.outcome)) problems.push('unknown outcome');
    if (!stored || stored.roll !== check?.roll) problems.push('roll not recorded in the world state');
    if (reply.index !== length + 1) problems.push('no narration right after the action line');
    if (LEAK_PATTERN.test(reply.message?.mes ?? '')) problems.push('frame text leaked into the reply');
    return {
        ok: problems.length === 0,
        problems,
        roll: check?.roll ?? null,
        outcome: check?.outcome ?? null,
        chance: check?.chance ?? null,
        key,
    };
}

async function runEncounterStep(hooks, wait, record) {
    if (typeof hooks.encounter !== 'function' || typeof hooks.encounterAction !== 'function') {
        return record('encounter', true, { reason: 'no encounter hooks' }, { skipped: true });
    }
    const model = await hooks.encounter();
    const picked = pickEncounterApproach(model);
    if (!picked.approach) {
        return record('encounter', true, { reason: picked.reason }, { skipped: true });
    }
    const approach = picked.approach;
    const before = summary(hooks.getState());
    const length = hooks.getChat().length;
    await hooks.encounterAction(approach);
    if (!(await waitForReply(hooks, { afterLength: length + 1, ...wait }))) {
        return record('encounter', false, { reason: 'no narration of the check', approach });
    }
    const judged = judgeEncounterCheck({
        chat: hooks.getChat(),
        state: hooks.getState(),
        length,
        approach,
        encounterKey: model.key ?? null,
    });
    if (!judged.ok) {
        return record('encounter', false, { approach, ...judged });
    }
    // Deleting the narration and the action line takes the roll back.
    await hooks.deleteLast(2);
    await hooks.sleep(500);
    const afterUndo = hooks.getState();
    const undone = !afterUndo?.flags?.encounter?.checks?.[judged.key]?.[approach]
        && summary(afterUndo).turn === before.turn;
    return record('encounter', undone, {
        approach,
        roll: judged.roll,
        outcome: judged.outcome,
        chance: judged.chance,
        undone,
        ...(undone ? {} : { reason: 'deleting the check did not take it back', after: summary(afterUndo) }),
    });
}
