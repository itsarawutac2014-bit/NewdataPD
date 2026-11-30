<?php
$data = json_decode(file_get_contents(__DIR__ . '/../data/orders_cache_2026.json'), true);
$recent = $data['machines']['YUELI']['recentOrders'] ?? [];
echo "Sample recent orders count: " . count($recent) . "\n";
$prefixes = [];
foreach ($recent as $r) {
    $w = $r['woNo'] ?? '';
    $p = substr($w, 0, 3);
    $prefixes[$p] = ($prefixes[$p] ?? 0) + 1;
    echo "woNo: $w\n";
}
echo "Prefixes in sample:\n";
print_r($prefixes);
