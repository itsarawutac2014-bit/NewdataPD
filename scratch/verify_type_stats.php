<?php
$data = json_decode(file_get_contents(__DIR__ . '/../data/orders_cache_2026.json'), true);
$typeRecs = $data['machines']['YUELI']['typeRecords'] ?? [];
echo "Total type records: " . count($typeRecs) . "\n";

$byType = [];
$byFlute = [];
$cross = [];
$totOrders = 0;
$totWeight = 0;
$totMeters = 0;

foreach ($typeRecs as $r) {
    $t = $r['t'] ?? 'OTHER';
    $f = $r['f'] ?? '-';
    $cnt = $r['orders'] ?? 0;
    $w = $r['weightKg'] ?? 0;
    $m = $r['lengthM'] ?? 0;

    $totOrders += $cnt;
    $totWeight += $w;
    $totMeters += $m;

    if (!isset($byType[$t])) $byType[$t] = ['orders' => 0, 'weightKg' => 0, 'lengthM' => 0];
    $byType[$t]['orders'] += $cnt;
    $byType[$t]['weightKg'] += $w;
    $byType[$t]['lengthM'] += $m;

    if (!isset($byFlute[$f])) $byFlute[$f] = ['orders' => 0, 'weightKg' => 0, 'lengthM' => 0];
    $byFlute[$f]['orders'] += $cnt;
    $byFlute[$f]['weightKg'] += $w;
    $byFlute[$f]['lengthM'] += $m;

    $cKey = "$f|$t";
    if (!isset($cross[$cKey])) $cross[$cKey] = ['orders' => 0, 'weightKg' => 0, 'lengthM' => 0];
    $cross[$cKey]['orders'] += $cnt;
    $cross[$cKey]['weightKg'] += $w;
    $cross[$cKey]['lengthM'] += $m;
}

echo "\n--- BY TYPE ---\n";
foreach ($byType as $t => $s) {
    $pctO = round(($s['orders'] / $totOrders) * 100, 2);
    $pctW = round(($s['weightKg'] / $totWeight) * 100, 2);
    $pctM = round(($s['lengthM'] / $totMeters) * 100, 2);
    echo sprintf("%-6s | Orders: %6d (%5.2f%%) | Meters: %12.1f m (%5.2f%%) | Weight: %12.1f kg (%5.2f%%) [%.1f ton]\n",
        $t, $s['orders'], $pctO, $s['lengthM'], $pctM, $s['weightKg'], $pctW, $s['weightKg'] / 1000);
}

echo "\n--- BY FLUTE ---\n";
foreach ($byFlute as $f => $s) {
    $pctO = round(($s['orders'] / $totOrders) * 100, 2);
    $pctW = round(($s['weightKg'] / $totWeight) * 100, 2);
    $pctM = round(($s['lengthM'] / $totMeters) * 100, 2);
    echo sprintf("%-6s | Orders: %6d (%5.2f%%) | Meters: %12.1f m (%5.2f%%) | Weight: %12.1f kg (%5.2f%%) [%.1f ton]\n",
        $f, $s['orders'], $pctO, $s['lengthM'], $pctM, $s['weightKg'], $pctW, $s['weightKg'] / 1000);
}

echo sprintf("\nTOTAL: Orders=%d, Meters=%.1f m, Weight=%.1f kg (%.1f ton)\n", $totOrders, $totMeters, $totWeight, $totWeight / 1000);
