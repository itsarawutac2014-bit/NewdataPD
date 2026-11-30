<?php
$sheetId = '1viioRJ5I3BmqiD7KLwSG9_uNQ_9u_a8LYR-4GaPGuYI';
$start = microtime(true);
$url = "https://docs.google.com/spreadsheets/d/$sheetId/gviz/tq?tqx=out:json&sheet=" . urlencode('Waste ');
$res = @file_get_contents($url);
$time = round(microtime(true) - $start, 3);
echo "Waste sheet size: " . strlen($res) . " bytes in $time seconds\n";
