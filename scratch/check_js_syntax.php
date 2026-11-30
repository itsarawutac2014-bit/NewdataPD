<?php
$js = file_get_contents(__DIR__ . '/../static-api.js');
$openBraces = substr_count($js, '{');
$closeBraces = substr_count($js, '}');
$openParens = substr_count($js, '(');
$closeParens = substr_count($js, ')');
echo "Braces: $openBraces open, $closeBraces close\n";
echo "Parens: $openParens open, $closeParens close\n";
if ($openBraces === $closeBraces && $openParens === $closeParens) {
    echo "static-api.js brackets match perfectly!\n";
} else {
    echo "MISMATCH DETECTED!\n";
}
