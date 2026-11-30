<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';

function gvizQuery($sheet) {
    global $sheetId;
    $url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&$sheet";
    $ctx = stream_context_create(['http' => ['timeout' => 25]]);
    $res = @file_get_contents($url, false, $ctx);
    if (!$res) return null;
    if (preg_match('/google\.visualization\.Query\.setResponse\((.*)\);/s', $res, $m)) {
        return json_decode($m[1], true);
    }
    return null;
}

$j1 = gvizQuery('gid=0');
$j2 = gvizQuery('sheet=' . urlencode('Waste '));

echo "J1 rows: " . count($j1['table']['rows'] ?? []) . "\n";
echo "J2 rows: " . count($j2['table']['rows'] ?? []) . "\n";

// Check November day 6 in J1:
foreach ($j1['table']['rows'] as $r) {
    $d = $r['c'][0]['v'] ?? $r['c'][0]['f'] ?? '';
    if (strpos($d, '06/11') !== false) {
        echo "Found in J1: $d | col7 (BHS C): " . ($r['c'][7]['v'] ?? 'null') . " | col8 (BHS O): " . ($r['c'][8]['v'] ?? 'null') . "\n";
    }
}

// Check November day 6 in J2 (col for month 11 is (11-1)*9 = 90):
$baseCol = (11 - 1) * 9;
echo "Base col for Month 11 in J2: $baseCol\n";
$foundDay6 = false;
foreach ($j2['table']['rows'] as $r) {
    $cCode = trim($r['c'][$baseCol]['v'] ?? '');
    if (strpos($cCode, '6/11') !== false || strpos($cCode, '06/11') !== false) {
        echo "Found Day 6 header in J2: $cCode\n";
        $foundDay6 = true;
    }
}
if (!$foundDay6) {
    echo "Day 6 NOT FOUND in J2 for Month 11 yet (or not entered in Waste tab)!\n";
}
