<?php
$c = json_decode(file_get_contents(__DIR__ . '/../data/waste_cache_2026.json'), true);
$d = $c['items']['BHS_11']['data'] ?? [];
echo "Cache has " . count($d) . " days:\n";
foreach ($d as $row) {
    echo $row['date'] . " -> consum: " . $row['consumption'] . "\n";
}
