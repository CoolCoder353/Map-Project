import { describe, expect, it } from 'vitest';
import { BoundaryIndex } from '../../src/pipeline/boundaries.js';
import { wayCameraSites } from '../../src/pipeline/osm-roads.js';
import { CameraSites, cameraFiles, compareName, siteFromListing, sitesFromCsv, spellOutRoad } from '../../src/pipeline/qld-cameras.js';

describe('Queensland camera site listings', () => {
  it('spells roads out as the map does', () => {
    expect(spellOutRoad('Gympie Rd')).toBe('Gympie Road');
    expect(spellOutRoad('Bruce Hwy')).toBe('Bruce Highway');
    expect(spellOutRoad('Pacific Mwy')).toBe('Pacific Motorway');
    expect(spellOutRoad('Cunningham Highway')).toBe('Cunningham Highway');
    expect(spellOutRoad('Mt Cotton Rd E')).toBe('Mount Cotton Road East');
    expect(spellOutRoad('St Lucia Tce')).toBe('St Lucia Terrace'); // a saint, not a street
    expect(spellOutRoad('Broadway')).toBe('Broadway');
    expect(spellOutRoad('  ')).toBe('');
  });

  it('reads a road and its suburbs, and the highway a street carries', () => {
    expect(siteFromListing('1', 'Gympie Rd, Kedron')).toEqual({ id: '1', descriptor: 'Gympie Rd, Kedron', roads: ['Gympie Road'], suburbs: ['Kedron'] });
    expect(siteFromListing('2', 'Lamb St (Bunya Hwy), Murgon')?.roads).toEqual(['Lamb Street', 'Bunya Highway']);
    expect(siteFromListing('3', 'Broadsound Rd (Bruce Hwy), Ooralea/Paget ')?.suburbs).toEqual(['Ooralea', 'Paget']);
    // Which way and when don't say where.
    expect(siteFromListing('4', 'Old Northern Rd, Everton Park [NB]*')).toMatchObject({ roads: ['Old Northern Road'], suburbs: ['Everton Park'] });
    expect(siteFromListing('5', 'North Rd, Wynnum West [School Zone]')?.suburbs).toEqual(['Wynnum West']);
    expect(siteFromListing('6', 'Somewhere')).toBeNull();
    expect(siteFromListing('', 'Gympie Rd, Kedron')).toBeNull();
    expect(siteFromListing('7', ', Kedron')).toBeNull();
    expect(siteFromListing('8', 'Gympie Rd, ')).toBeNull();
  });

  it('takes the active sites from the mobile list and the trailer list', () => {
    const mobile =
      '\uFEFFSite Number,Site Type,Site Status,Primary Descriptor\r\n' +
      '724101002,Primary,Active,"Orange Grove Rd, Coopers Plains"\r\n' +
      '726562401,School,Parked,"Rosemary St, Inala"\r\n';
    expect(sitesFromCsv(mobile).map((s) => s.id)).toEqual(['724101002']);
    const trailer = 'Site Code,Location Name,Status Description\nTCO287917,"Pacific Mwy, Buranda",Active\nTCO187902,"Gympie Arterial Rd, Bald Hills [NB]",Parked\n';
    expect(sitesFromCsv(trailer)).toEqual([{ id: 'TCO287917', descriptor: 'Pacific Mwy, Buranda', roads: ['Pacific Motorway'], suburbs: ['Buranda'] }]);
    expect(sitesFromCsv('')).toEqual([]);
    expect(() => sitesFromCsv('Where,When\nx,y\n')).toThrow("A camera sites file has columns this doesn't know: Where, When");
  });

  it('finds the CSV files in the dataset’s description', () => {
    const description = {
      result: {
        resources: [
          { format: 'CSV', name: 'Active mobile speed camera sites', url: 'https://example.test/mobile.csv' },
          { format: 'PDF', name: 'Notes', url: 'https://example.test/notes.pdf' },
          { format: 'csv', name: 'Insecure', url: 'http://example.test/x.csv' },
        ],
      },
    };
    expect(cameraFiles(description)).toEqual([{ name: 'Active mobile speed camera sites', url: 'https://example.test/mobile.csv' }]);
    expect(() => cameraFiles({})).toThrow('The camera sites dataset lists no CSV files');
  });
});

describe('matching camera sites to roads', () => {
  // Kedron, a square from 153.02 to 153.04 east; Lutwyche beside it to the west, the boundary
  // running down the middle of Gympie Road at 153.02.
  const square = (name: string, x0: number, x1: number) => ({
    type: 'Feature' as const,
    properties: { boundary: 'administrative', admin_level: '10', name },
    geometry: { type: 'Polygon', coordinates: [[[x0, -27.45], [x1, -27.45], [x1, -27.43], [x0, -27.43], [x0, -27.45]]] },
  });
  const boundaries = new BoundaryIndex();
  boundaries.addFeature(square('Kedron', 153.02, 153.04));
  boundaries.addFeature(square('Lutwyche', 153.0, 153.02));
  const sites = new CameraSites([
    siteFromListing('1', 'Gympie Rd, Kedron')!,
    siteFromListing('2', 'Lamb St (Bunya Hwy), Lutwyche')!,
    siteFromListing('3', 'Mossman-Mount Molloy Rd, Lutwyche')!,
  ]);
  const road = (id: string, tags: Record<string, string>, coordinates: number[][]) => ({
    type: 'Feature' as const,
    id,
    properties: tags,
    geometry: { type: 'LineString', coordinates },
  });

  it('asks osmium for ways with the sites’ road names, in short lists', () => {
    expect(sites.osmiumFilters()).toEqual([
      'w/name=Bunya Highway,Gympie Road,Lamb Street,Mossman - Mount Molloy Road,Mossman Mount Molloy Road,Mossman-Mount Molloy Road,Mossman–Mount Molloy Road',
    ]);
    const many = new CameraSites(Array.from({ length: 450 }, (_, i) => siteFromListing(String(i), `Road ${i} Rd, Kedron`)!));
    expect(many.osmiumFilters()).toHaveLength(3);
    expect(new CameraSites([{ id: 'x', descriptor: '', roads: ['A, B Road'], suburbs: ['Kedron'] }]).osmiumFilters()).toEqual([]);
  });

  it('matches a road by name inside its suburb, or along its edge', () => {
    // Inside Kedron.
    expect(sites.matchWay(['Gympie Road'], [[153.03, -27.44], [153.031, -27.44]], boundaries)).toEqual(['1']);
    // Along the edge: the road is the boundary, its points on the Lutwyche side.
    expect(sites.matchWay(['Gympie Road'], [[153.0199, -27.445], [153.0199, -27.435]], boundaries)).toEqual(['1']);
    // The same name in another suburb, far off.
    expect(sites.matchWay(['Gympie Road'], [[153.01, -27.44], [153.011, -27.44]], boundaries)).toEqual([]);
    // Case and dashes don't count; another of its names does.
    expect(sites.matchWay(['MOSSMAN – MOUNT MOLLOY ROAD'], [[153.01, -27.44], [153.011, -27.44]], boundaries)).toEqual(['3']);
    expect(sites.matchWay(['Mossman Mount Molloy Road'], [[153.01, -27.44], [153.011, -27.44]], boundaries)).toEqual(['3']);
    expect(sites.matchWay([undefined, 'Bunya Highway'], [[153.01, -27.44], [153.011, -27.44]], boundaries)).toEqual(['2']);
    expect(sites.matchWay(['Other Road'], [[153.03, -27.44]], boundaries)).toEqual([]);
    expect(sites.matchWay(['Gympie Road'], [], boundaries)).toEqual([]);
    expect(compareName(' Mossman  -  Mount Molloy Road ')).toBe('mossman mount molloy road');
  });

  it('takes only roads a car drives on, as ways', () => {
    const line = [[153.03, -27.44], [153.031, -27.44]];
    expect(wayCameraSites(road('w1', { highway: 'primary', name: 'Gympie Road' }, line), sites, boundaries)).toEqual(['1']);
    expect(wayCameraSites(road('w2', { highway: 'footway', name: 'Gympie Road' }, line), sites, boundaries)).toEqual([]);
    expect(wayCameraSites(road('n3', { highway: 'primary', name: 'Gympie Road' }, line), sites, boundaries)).toEqual([]);
    const split = { ...road('w4', { highway: 'trunk', official_name: 'Gympie Road' }, []), geometry: { type: 'MultiLineString', coordinates: [line, line] } };
    expect(wayCameraSites(split, sites, boundaries)).toEqual(['1']);
    expect(wayCameraSites({ ...road('w5', { highway: 'primary', name: 'Gympie Road' }, []), geometry: null }, sites, boundaries)).toEqual([]);
  });
});
