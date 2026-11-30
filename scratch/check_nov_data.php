<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';

function gvizQuery($sheet, $tq = '') {
    global $sheetId;
    $url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&$sheet" . ($tq ? "&tq=" . urlencode($tq) : "");
    $ctx = stream_context_create(['http' => ['timeout' => 20]]);
    $res = @file_get_contents($url, false, $ctx);
    if (!$res) return null;
    if (preg_match('/google\.visualization\.Query\.setResponse\((.*)\);/s', $res, $m)) {
        return json_decode($m[1], true);
    }
    return null;
}

echo "Checking Sheet 1 (gid=0) for November 2026 dates...\n";
$j1 = gvizQuery('gid=0');
$rows1 = $j1['table']['rows'] ?? [];
$novDates = [];
foreach ($rows1 as $r) {
    $c = $r['c'] ?? [];
    $d = $c[0]['v'] ?? $c[0]['f'] ?? '';
    if (strpos($d, '/11/') !== false || strpos($d, '/11/2026') !== false) {
        $novDates[] = [
            'date' => $d,
            'bhs_c' => $c[7]['v'] ?? 0,
            'bhs_o' => $c[8]['v'] ?? 0,
            'bhs_w' => $c[11]['v'] ?? 0
        ];
    }
}
echo "Found " . count($novDates) . " rows for November:\n";
foreach ($novDates as $nd) {
    echo $nd['date'] . " -> Consum: " . $nd['bhs_c'] . ", Output: " . $nd['bhs_o'] . ", Waste: " . $nd['bhs_w'] . "\n";
}
