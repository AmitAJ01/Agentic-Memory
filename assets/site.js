const menuButton=document.querySelector(".menu-toggle");
const nav=document.querySelector(".nav-links");
if(menuButton&&nav)menuButton.addEventListener("click",()=>nav.classList.toggle("open"));
