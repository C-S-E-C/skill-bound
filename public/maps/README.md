# This is a map folder
## how to make a map
<hr>
#### map should be 100\*100 or else it may have problems.
#### One row per line, every row the same width (100 characters).
#### A credit line appended after the grid is ignored (e.g. `MAP BY VFD9654`).
#### Use thease to make a map
`
G - Bush

W - Water

B - Block

A - Air
`
#### example:
`
AABBAA
AABBAA
BBAABB
`
This is an example of the file layout, however the size is wrong: a real map is 100 rows
of 100 characters each. Line breaks are the row separators, so a single-line file is read
as one row and will not load as intended.
