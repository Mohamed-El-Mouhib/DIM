import { convertToLoadoutItem, newLoadout } from 'app/loadout-drawer/loadout-utils';
import { UNSET_PLUG_HASH } from 'app/loadout/known-values';
import { Loadout, LoadoutItem } from 'app/loadout/loadout-types';
import { DEFAULT_ORNAMENTS, DEFAULT_SHADER } from 'app/search/d2-known-values';
import { canonicalFilterFormats, ItemFilter } from 'app/search/filter-types';
import { buildSearchConfig } from 'app/search/search-config';
import { makeSearchFilterFactory } from 'app/search/search-filter';
import { DestinyClass } from 'bungie-api-ts/destiny2';
import { BucketHashes } from 'data/d2/generated-enums';
import { reaperModHash } from 'testing/test-item-utils';
import { getTestDefinitions, getTestStores, setupi18n } from 'testing/test-utils';
import { buildLoadoutsFiltersMap } from './loadout-search-filter';

describe('buildSearchConfig', () => {
  const searchConfig = buildLoadoutsFiltersMap(2);

  test('generates a reasonable filter map', () => {
    expect(Object.keys(searchConfig.isFilters).sort()).toMatchSnapshot('is filters');
    expect(Object.keys(searchConfig.kvFilters).sort()).toMatchSnapshot('key-value filters');
  });

  test('filter formats specify unambiguous formats ', () => {
    /*
     * We have a bunch of filter formats for which `keyword:value`
     * with purely alphabetic values can be valid syntax. Filters should
     * avoid specifying more than one of these.
     * query and freeform filters are sort of the same thing,
     * except queries are exhaustive and freeform aren't. Overloaded
     * range filters can also accept single words as filter value,
     * because `season:worthy` is actually `season:10` and we don't
     * want these to be mistaken for queries or freeforms.
     */

    for (const filter of searchConfig.allFilters) {
      let formats = canonicalFilterFormats(filter.format);

      if (formats.length < 1) {
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        throw new Error(`filter ${filter.keywords} has no formats`);
      }

      formats = formats.filter(
        (f) => f === 'query' || f === 'freeform' || (f === 'range' && filter.overload),
      );
      if (formats.length > 1) {
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        throw new Error(`filter ${filter.keywords} specifies ambiguous formats ${formats}`);
      }
    }
  });
});

describe('perkname and exactperk filters', () => {
  const luminousVoid = 3236196104;
  const luxeVisage = 1880090831;
  const flutedBarrel = 1840239774;
  let filter: (query: string) => ItemFilter<Loadout>;
  let suggestions: (loadouts: Loadout[]) => string[];
  let helmet: LoadoutItem;
  let weapon: LoadoutItem;
  let barrelSocket: number;

  beforeAll(async () => {
    await setupi18n();
    const [stores, d2Definitions] = await Promise.all([getTestStores(), getTestDefinitions()]);
    const hunter = stores.find((s) => s.classType === DestinyClass.Hunter)!;
    const allItems = stores.flatMap((s) => s.items);
    const context = { selectedLoadoutsStore: hunter, allItems, d2Definitions };
    const config = (loadouts: Loadout[]) =>
      buildSearchConfig('en', { ...context, loadouts }, buildLoadoutsFiltersMap(2));
    filter = makeSearchFilterFactory(config([]), {
      ...context,
      language: 'en',
      loadoutsByItem: {},
    });
    suggestions = (loadouts) => config(loadouts).suggestions.map((s) => s.rawText);

    // The Hunter's equipped Prime Zealot Mask has Queensguard Valor applied.
    helmet = convertToLoadoutItem(
      hunter.items.find((i) => i.equipped && i.bucket.hash === BucketHashes.Helmet)!,
      true,
    );
    const item = allItems.find((i) => i.name === 'All or Nothing')!;
    weapon = convertToLoadoutItem(item, true);
    barrelSocket = item.sockets!.allSockets.find((s) =>
      s.plugOptions.some((p) => p.plugDef.hash === flutedBarrel),
    )!.socketIndex;
  });

  test('matches the equipped shader unless the loadout replaces or clears it', () => {
    const equipped = newLoadout('Equipped', [helmet]);
    const replace = newLoadout('Replace', [helmet]);
    replace.parameters = { modsByBucket: { [BucketHashes.Helmet]: [luminousVoid] } };
    const reset = newLoadout('Reset', [helmet]);
    reset.parameters = {
      modsByBucket: { [BucketHashes.Helmet]: [DEFAULT_SHADER, DEFAULT_ORNAMENTS[2]] },
    };
    const loadouts = [equipped, replace, reset];

    expect(loadouts.filter(filter('perkname:queensguard'))).toEqual([equipped]);
    expect(loadouts.filter(filter('exactperk:"queensguard valor"'))).toEqual([equipped]);
    expect(loadouts.filter(filter('exactperk:queensguard'))).toEqual([]);
    expect(loadouts.filter(filter('perkname:"luminous void"'))).toEqual([replace]);
    expect(loadouts.filter(filter('exactperk:"default shader"'))).toEqual([reset]);
    expect(suggestions([equipped])).toContain('exactperk:"queensguard valor"');
    expect(suggestions([replace])).not.toContain('exactperk:"queensguard valor"');
    const names = suggestions([reset]);
    expect(names).not.toContain('exactperk:"default shader"');
    expect(names).not.toContain('exactperk:"default ornament"');
  });

  test('searches available perks unless a specific perk is selected', () => {
    const selected = { ...weapon, socketOverrides: { [barrelSocket]: flutedBarrel } };
    const unset = { ...weapon, socketOverrides: { [barrelSocket]: UNSET_PLUG_HASH } };
    const base = newLoadout('Base', [weapon]);
    const override = newLoadout('Override', [selected]);
    const cleared = newLoadout('Cleared', [unset]);
    const loadouts = [base, override, cleared];

    expect(loadouts.filter(filter('exactperk:"chambered compensator"'))).toEqual([base, cleared]);
    expect(loadouts.filter(filter('exactperk:"fluted barrel"'))).toEqual(loadouts);
    const names = suggestions([override]);
    expect(names).toContain('exactperk:"fluted barrel"');
    expect(names).not.toContain('exactperk:"chambered compensator"');
  });

  test('keeps a saved perk searchable when its item is missing', () => {
    const missing = {
      ...weapon,
      id: 'missing',
      craftedDate: undefined,
      socketOverrides: { [barrelSocket]: flutedBarrel },
    };
    const loadout = newLoadout('Missing item', [missing]);
    expect(filter('perkname:fluted')(loadout)).toBe(true);
    expect(suggestions([loadout])).toContain('exactperk:"fluted barrel"');
  });

  test('searches and suggests mods and fashion for the selected class', () => {
    const fashion = newLoadout('Fashion', [], DestinyClass.Hunter);
    fashion.parameters = { modsByBucket: { [BucketHashes.Helmet]: [luminousVoid, luxeVisage] } };
    const mods = newLoadout('Mods', [], DestinyClass.Hunter);
    mods.parameters = { mods: [reaperModHash] };
    const titan = { ...mods, classType: DestinyClass.Titan };

    expect(filter('exactperk:"luminous void"')(fashion)).toBe(true);
    expect(filter('perkname:"luxe visage"')(fashion)).toBe(true);
    expect([mods, titan].filter(filter('perkname:reaper'))).toEqual([mods]);
    const names = suggestions([fashion, mods]);
    expect(names).toContain('exactperk:"luminous void"');
    expect(names).toContain('exactperk:"luxe visage"');
    expect(names).toContain('exactperk:reaper');
    expect(suggestions([titan])).not.toContain('exactperk:reaper');
  });
});
