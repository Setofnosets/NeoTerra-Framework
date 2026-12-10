import test from 'node:test';
import assert from 'node:assert/strict';

import { resourceLabels, HERO_LABELS, VILLAIN_LABELS } from '../src/ui/resource-labels.js';

test('resourceLabels picks villain words only for the villain role', () => {
    assert.equal(resourceLabels({ playerRole: 'villain' }).stamina, 'Dominion');
    assert.equal(resourceLabels({ playerRole: 'villain' }).willpower, 'Conviction');
    assert.equal(resourceLabels('villain'), VILLAIN_LABELS);
    assert.equal(resourceLabels({ playerRole: 'hero' }), HERO_LABELS);
    assert.equal(resourceLabels(null), HERO_LABELS);
    assert.equal(resourceLabels({}).stamina, 'Stamina');
});
