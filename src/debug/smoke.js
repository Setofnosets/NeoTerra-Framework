/**
 * Live smoke playthrough: drives the real chat through the Foundation loop
 * (dialogue → travel → swipe → edit → delete) and checks the world state after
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
export async function runSmoke(hooks, { timeoutMs = 240000, settleMs = 1000, pollMs = 500, log = () => {} } = {}) {
    const steps = [];
    const record = (step, ok, detail = {}, extra = {}) => {
        const entry = { step, ok, detail, ...extra };
        steps.push(entry);
        log(entry);
        return ok;
    };
    const finish = () => ({ ok: steps.every((entry) => entry.ok), steps });
    const wait = { timeoutMs, settleMs, pollMs };

    // 0. A world exists and is settled.
    const start = hooks.getState();
    if (!record('world', Boolean(start?.scene?.locationId), summary(start))) {
        return finish();
    }
    if (!(await waitSettled(hooks, wait))) {
        record('settle', false, { reason: 'timeout before start' });
        return finish();
    }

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

    // 6. Encounter outcomes arrive in phase 2 step 5.
    record('encounter', true, { reason: 'pending phase 2 step 5' }, { skipped: true });
    return finish();
}
