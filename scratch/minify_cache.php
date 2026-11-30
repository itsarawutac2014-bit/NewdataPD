<?php
$p = __DIR__ . '/../data/orders_cache_2026.json';
$d = json_decode(file_get_contents($p), true);
file_put_contents($p, json_encode($d, JSON_UNESCAPED_UNICODE));
echo 'Minified cache size: ' . round(filesize($p) / 1024, 1) . " KB\n";
