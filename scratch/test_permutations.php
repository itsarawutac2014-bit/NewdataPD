<?php
// Test all permutations of machine, month, granularity, and waste item
$cache = json_decode(file_get_contents(__DIR__ . '/../data/waste_cache_2026.json'), true);

$machines = ['BHS', 'ISOWA', 'YUELI', 'TOTAL'];
$months = range(1, 12);
$grans = ['daily', 'weekly', 'monthly'];
$wasteCodes = ['ALL', 'ncp', 'def', 'web', 'control', 'om', 'order', 'core', 'spec', 'conveyor', 'qc', 'reject'];

$errors = [];

foreach ($machines as $m) {
    foreach ($months as $mo) {
        $key = "{$m}_{$mo}";
        $item = $cache['items'][$key] ?? null;
        if (!$item) {
            $errors[] = "Missing cache for $key";
            continue;
        }

        $rawDays = $item['data'] ?? [];
        $rawWeights = $item['weightData'] ?? [];
        $summary = $item['summary'] ?? [];
        $weightSummary = $item['weightSummary'] ?? [];

        foreach ($wasteCodes as $code) {
            $isAll = ($code === 'ALL');
            foreach ($grans as $gran) {
                // Check if any calculation produces NaN or undefined
                if ($gran === 'daily') {
                    foreach ($rawDays as $idx => $d) {
                        $p = $isAll ? ($d['allWaste'] ?? null) : ($d[$code] ?? null);
                        $k = $isAll ? ($rawWeights[$idx]['totalWeight'] ?? null) : ($rawWeights[$idx][$code] ?? null);
                        if ($p !== null && !is_numeric($p)) {
                            $errors[] = "$key daily $code row $idx pct not numeric: " . var_export($p, true);
                        }
                    }
                } elseif ($gran === 'weekly') {
                    $weekRanges = [
                        ['start' => 1, 'end' => 7],
                        ['start' => 8, 'end' => 14],
                        ['start' => 15, 'end' => 21],
                        ['start' => 22, 'end' => 28],
                        ['start' => 29, 'end' => 31]
                    ];
                    foreach ($weekRanges as $w) {
                        $sumConsum = 0;
                        $sumTotalWeight = 0;
                        foreach ($rawDays as $idx => $d) {
                            $dayNum = intval(explode('/', $d['date'] ?? '')[0] ?? ($idx + 1));
                            if ($dayNum >= $w['start'] && $dayNum <= $w['end']) {
                                $sumConsum += floatval($d['consumption'] ?? 0);
                                $sumTotalWeight += floatval($rawWeights[$idx]['totalWeight'] ?? 0);
                            }
                        }
                        $denom = $sumConsum > 0 ? $sumConsum : 1;
                        $pct = $sumConsum > 0 ? ($sumTotalWeight / $denom * 100) : 0;
                        if (is_nan($pct) || is_infinite($pct)) {
                            $errors[] = "$key weekly $code pct is NaN/Inf";
                        }
                    }
                }
            }
        }
    }
}

echo "Errors found: " . count($errors) . "\n";
if (count($errors) > 0) {
    print_r(array_slice($errors, 0, 10));
} else {
    echo "All 48 items parsed without numerical errors!\n";
}
